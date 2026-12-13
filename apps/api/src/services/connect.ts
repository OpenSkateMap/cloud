import type { Database } from "@openskatemap/db";
import { oauthAccessToken, oauthClient, oauthConnectCode, oauthConsent, oauthRefreshToken, session } from "@openskatemap/db/schema";
import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { AppError } from "../lib/errors.ts";
import { err, ok, type Result } from "../lib/result.ts";
import { inTransaction, isUniqueViolation } from "../lib/transaction.ts";

// No 0/O, 1/I/L: the code is read off one screen and typed or scanned on another.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
export const CONNECT_CODE_TTL_MS = 10 * 60 * 1000;

const notFound = { code: "not_found", message: "This code is unknown, used or expired; start connecting again" } as const satisfies AppError;

export function newConnectCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2));
  let code = "";
  // Rejection sampling keeps every letter equally likely.
  for (const byte of bytes) {
    if (byte >= 248) continue;
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    if (code.length === CODE_LENGTH) return code;
  }
  return newConnectCode();
}

/** Accepts what a person may type: lower case, spaces or a dash between the halves. */
export const normalizeConnectCode = (raw: string) => raw.toUpperCase().replace(/[\s-]/g, "");

export async function hashSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The session behind a connection is never handed out; this marks it so revoking the connection can end it. */
export const connectionSessionAgent = (clientId: string) => `oauth-connection:${clientId}`;

export interface PendingAuthorization {
  readonly oauthQuery: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly expiresAt: Date;
}

export async function startConnect(db: Database, pending: PendingAuthorization): Promise<{ code: string; browserSecret: string }> {
  const browserSecret = crypto.randomUUID() + crypto.randomUUID();
  const browserSecretHash = await hashSecret(browserSecret);
  for (;;) {
    const code = newConnectCode();
    try {
      await db.insert(oauthConnectCode).values({ code, browserSecretHash, ...pending, scopes: [...pending.scopes] });
      return { code, browserSecret };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
}

const isOpen = (code: string, now: Date) =>
  and(eq(oauthConnectCode.code, code), isNull(oauthConnectCode.decision), gt(oauthConnectCode.expiresAt, now));

export interface ConnectRequest {
  readonly clientName: string;
  /** Who vouches for the agent: its metadata document's host, which `clientName` can't fake. */
  readonly clientHost: string;
  /** Where the browser goes back to, when that's another host (a local agent's `localhost`). */
  readonly redirectHost: string | null;
  readonly clientUri: string | null;
  readonly logoUri: string | null;
  readonly scopes: string[];
}

export async function connectRequest(db: Database, code: string, now = new Date()): Promise<Result<ConnectRequest, AppError>> {
  const [row] = await db
    .select({
      clientName: oauthClient.name,
      clientId: oauthClient.clientId,
      clientUri: oauthClient.uri,
      logoUri: oauthClient.icon,
      scopes: oauthConnectCode.scopes,
      oauthQuery: oauthConnectCode.oauthQuery,
    })
    .from(oauthConnectCode)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConnectCode.clientId))
    .where(isOpen(code, now));
  if (!row) return err(notFound);
  const redirectHost = hostOf(new URLSearchParams(row.oauthQuery).get("redirect_uri") ?? "");
  const clientHost = hostOf(row.clientId) ?? redirectHost ?? row.clientId;
  return ok({
    clientName: row.clientName ?? clientHost,
    clientHost,
    redirectHost: redirectHost === clientHost ? null : redirectHost,
    clientUri: row.clientUri,
    logoUri: row.logoUri,
    scopes: row.scopes,
  });
}

function hostOf(uri: string): string | null {
  try {
    const url = new URL(uri);
    return url.protocol === "https:" || url.protocol === "http:" ? url.hostname : null;
  } catch {
    return null;
  }
}

/** Whether this browser (by its cookie's secret) started `code`, and nobody has decided it yet. */
export async function holdsOpenCode(db: Database, code: string, browserSecret: string, now = new Date()): Promise<boolean> {
  const browserSecretHash = await hashSecret(browserSecret);
  return (await db.$count(oauthConnectCode, and(isOpen(code, now), eq(oauthConnectCode.browserSecretHash, browserSecretHash)))) > 0;
}

export async function decideConnect(db: Database, code: string, userId: string, decision: "approved" | "denied", now = new Date()): Promise<Result<void, AppError>> {
  const decided = await db
    .update(oauthConnectCode)
    .set({ decision, userId, decidedAt: now })
    .where(isOpen(code, now))
    .returning({ code: oauthConnectCode.code });
  return decided.length > 0 ? ok(undefined) : err(notFound);
}

export type ConnectClaim =
  | { readonly state: "pending" }
  | { readonly state: "gone" }
  | { readonly state: "decided"; readonly decision: "approved" | "denied"; readonly userId: string; readonly clientId: string; readonly oauthQuery: string };

/** The browser holding the secret takes the decision exactly once; a second poll finds it gone. */
export async function claimConnect(db: Database, code: string, browserSecret: string, now = new Date()): Promise<ConnectClaim> {
  const browserSecretHash = await hashSecret(browserSecret);
  const mine = and(eq(oauthConnectCode.code, code), eq(oauthConnectCode.browserSecretHash, browserSecretHash), gt(oauthConnectCode.expiresAt, now));
  const [claimed] = await db
    .update(oauthConnectCode)
    .set({ claimedAt: now })
    .where(and(mine, isNotNull(oauthConnectCode.decision), isNull(oauthConnectCode.claimedAt)))
    .returning();
  if (claimed?.decision && claimed.userId) {
    return { state: "decided", decision: claimed.decision, userId: claimed.userId, clientId: claimed.clientId, oauthQuery: claimed.oauthQuery };
  }
  const waiting = await db.$count(oauthConnectCode, and(mine, isNull(oauthConnectCode.decision)));
  return waiting > 0 ? { state: "pending" } : { state: "gone" };
}

export interface Connection {
  readonly id: string;
  readonly clientName: string;
  readonly createdAt: string;
}

export async function connections(db: Database, userId: string): Promise<Connection[]> {
  const rows = await db
    .select({ id: oauthConsent.id, clientName: oauthClient.name, clientId: oauthClient.clientId, createdAt: oauthConsent.createdAt })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, userId))
    .orderBy(desc(oauthConsent.createdAt));
  return rows.map((row) => ({ id: row.id, clientName: row.clientName ?? row.clientId, createdAt: row.createdAt.toISOString() }));
}

/** A connection is the consent; its tokens and its session go with it, so the agent can't act again without approval. */
export async function revokeConnection(db: Database, userId: string, connectionId: string): Promise<Result<void, AppError>> {
  return inTransaction(db, async (tx): Promise<Result<void, AppError>> => {
    const [consent] = await tx
      .delete(oauthConsent)
      .where(and(eq(oauthConsent.id, connectionId), eq(oauthConsent.userId, userId)))
      .returning({ clientId: oauthConsent.clientId });
    if (!consent) return err({ code: "not_found", message: "No such connection" });
    const theirs = (table: typeof oauthAccessToken | typeof oauthRefreshToken) => and(eq(table.clientId, consent.clientId), eq(table.userId, userId));
    await tx.delete(oauthAccessToken).where(theirs(oauthAccessToken));
    await tx.delete(oauthRefreshToken).where(theirs(oauthRefreshToken));
    await tx.delete(session).where(and(eq(session.userId, userId), eq(session.userAgent, connectionSessionAgent(consent.clientId))));
    return ok(undefined);
  });
}

/** Revoking a connection must stop its access tokens at once, though each one verifies until it expires. */
export async function isConnected(db: Database, userId: string, clientId: string): Promise<boolean> {
  return (await db.$count(oauthConsent, and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))) > 0;
}

export const sweepConnectCodes = (db: Database, now: Date) =>
  db.delete(oauthConnectCode).where(sql`${oauthConnectCode.expiresAt} < ${now}`);
