import type { Database } from "@openskatemap/db";
import { verification } from "@openskatemap/db/schema";
import { and, eq, gt } from "drizzle-orm";
import { err, ok, type Result } from "../lib/result.ts";

export const CODE_LIFETIME_MINUTES = 10;
const RESEND_AFTER_SECONDS = 30;
// Six digits leave a million guesses; five per code keeps a lucky guess at 1 in 200,000.
const ATTEMPTS = 5;

/** Who a code is for: signing in as an address, or adding it to one account. */
export type CodePurpose = { readonly kind: "sign-in" } | { readonly kind: "link"; readonly userId: string };

const identifierOf = (purpose: CodePurpose, email: string) =>
  purpose.kind === "sign-in" ? `email-code:sign-in:${email}` : `email-code:link:${purpose.userId}:${email}`;

// Keyed by the server secret, so the table alone can't be searched for a code's six digits.
async function seal(secret: string, identifier: string, code: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${identifier}:${code}`));
  return btoa(String.fromCharCode(...new Uint8Array(mac)));
}

function newCode(): string {
  // 2^32 is not a multiple of a million; drawing below the largest multiple keeps every code equally likely.
  const limit = Math.floor(2 ** 32 / 1_000_000) * 1_000_000;
  for (;;) {
    const [value = limit] = crypto.getRandomValues(new Uint32Array(1));
    if (value < limit) return String(value % 1_000_000).padStart(6, "0");
  }
}

const stored = (attempts: number, sealed: string) => `${attempts}:${sealed}`;

/** A fresh code replaces any earlier one; asking again within 30 s answers with the seconds left instead. */
export async function issueCode(
  db: Database,
  secret: string,
  purpose: CodePurpose,
  email: string,
  now = new Date(),
): Promise<Result<string, { readonly retryAfterSeconds: number }>> {
  const identifier = identifierOf(purpose, email);
  const [recent] = await db
    .select({ createdAt: verification.createdAt })
    .from(verification)
    .where(and(eq(verification.identifier, identifier), gt(verification.createdAt, new Date(now.getTime() - RESEND_AFTER_SECONDS * 1000))));
  if (recent) {
    return err({ retryAfterSeconds: Math.max(1, Math.ceil(RESEND_AFTER_SECONDS - (now.getTime() - recent.createdAt.getTime()) / 1000)) });
  }
  const code = newCode();
  const value = stored(0, await seal(secret, identifier, code));
  await db.transaction(async (tx) => {
    await tx.delete(verification).where(eq(verification.identifier, identifier));
    await tx.insert(verification).values({
      id: crypto.randomUUID(),
      identifier,
      value,
      expiresAt: new Date(now.getTime() + CODE_LIFETIME_MINUTES * 60_000),
      createdAt: now,
      updatedAt: now,
    });
  });
  return ok(code);
}

/** Spends the code: right once, then gone; wrong five times, gone too. */
export async function redeemCode(db: Database, secret: string, purpose: CodePurpose, email: string, code: string, now = new Date()): Promise<boolean> {
  const identifier = identifierOf(purpose, email);
  const [row] = await db
    .select()
    .from(verification)
    .where(and(eq(verification.identifier, identifier), gt(verification.expiresAt, now)));
  if (!row) return false;
  const [attemptsText = "", sealed = ""] = row.value.split(/:(.*)/s);
  const attempts = Number(attemptsText);
  if (sealed === (await seal(secret, identifier, code))) {
    // Two requests with the right code race here; only the one that deletes the row wins.
    const spent = await db.delete(verification).where(and(eq(verification.id, row.id), eq(verification.value, row.value))).returning({ id: verification.id });
    return spent.length === 1;
  }
  if (attempts + 1 >= ATTEMPTS) await db.delete(verification).where(eq(verification.id, row.id));
  else await db.update(verification).set({ value: stored(attempts + 1, sealed), updatedAt: now }).where(and(eq(verification.id, row.id), eq(verification.value, row.value)));
  return false;
}
