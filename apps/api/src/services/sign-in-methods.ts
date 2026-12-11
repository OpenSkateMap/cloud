import type { Database } from "@openskatemap/db";
import { account, user } from "@openskatemap/db/schema";
import { generateId } from "better-auth";
import { verifyProviderIdToken } from "better-auth/oauth2";
import { and, asc, eq, ne } from "drizzle-orm";
import { decodeJwt } from "jose";
import type { Auth } from "../auth/create-auth.ts";
import type { AppError } from "../lib/errors.ts";
import { err, ok, type Result } from "../lib/result.ts";
import { inTransaction, isUniqueViolation } from "../lib/transaction.ts";

export const SIGN_IN_PROVIDERS = ["apple", "google", "email"] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];
export type IdTokenProvider = Exclude<SignInProvider, "email">;

export interface SignInMethod {
  readonly provider: SignInProvider;
  readonly email: string | null;
}

/** A sign-in its holder just proved: an identity token we verified, or a code mailed to the address. */
export interface Identity {
  readonly provider: SignInProvider;
  readonly accountId: string;
  /** Confirmed by the provider; null when it didn't share or confirm one. */
  readonly email: string | null;
  readonly name: string;
  readonly image?: string | undefined;
  readonly idToken?: string | undefined;
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const emailIdentity = (email: string): Identity => ({ provider: "email", accountId: email, email, name: "" });

const emailInUse: AppError = {
  code: "email_in_use",
  message: "This email belongs to an account that signs in another way. Sign in the way you did before, then connect this in Settings.",
};
const linkedElsewhere: AppError = { code: "already_linked_elsewhere", message: "This sign-in already belongs to another account" };
const lastMethod: AppError = { code: "last_method", message: "Add another way to sign in before removing this one" };

const isProvider = (value: string): value is SignInProvider => (SIGN_IN_PROVIDERS as readonly string[]).includes(value);

// The stored token was verified when it was saved; reading its email back needs no signature check.
function emailClaim(idToken: string | null): string | null {
  if (!idToken) return null;
  try {
    const { email } = decodeJwt(idToken);
    return typeof email === "string" ? normalizeEmail(email) : null;
  } catch {
    return null;
  }
}

export async function verifyIdToken(
  auth: Auth,
  provider: IdTokenProvider,
  idToken: string,
  nonce?: string,
): Promise<Result<Identity, "invalid" | "off">> {
  const context = await auth.$context;
  const verifier = context.socialProviders.find((candidate) => candidate.id === provider);
  if (!verifier) return err("off");
  if (!(await verifyProviderIdToken(verifier, idToken, nonce))) return err("invalid");
  const claims = decodeJwt(idToken);
  if (typeof claims.sub !== "string" || claims.sub.length === 0) return err("invalid");
  // Apple sends `email_verified` as the string "true".
  const confirmed = claims.email_verified === true || claims.email_verified === "true";
  return ok({
    provider,
    accountId: claims.sub,
    email: confirmed && typeof claims.email === "string" ? normalizeEmail(claims.email) : null,
    name: typeof claims.name === "string" ? claims.name.slice(0, 100) : "",
    image: typeof claims.picture === "string" ? claims.picture : undefined,
    idToken,
  });
}

export async function signInMethods(db: Database, userId: string): Promise<SignInMethod[]> {
  const rows = await db
    .select({ providerId: account.providerId, accountId: account.accountId, idToken: account.idToken })
    .from(account)
    .where(eq(account.userId, userId))
    .orderBy(asc(account.createdAt));
  return rows.flatMap(({ providerId, accountId, idToken }) =>
    isProvider(providerId) ? [{ provider: providerId, email: providerId === "email" ? accountId : emailClaim(idToken) }] : [],
  );
}

async function ownerOf(db: Database, { provider, accountId }: Pick<Identity, "provider" | "accountId">) {
  const [row] = await db
    .select({ id: account.id, userId: account.userId })
    .from(account)
    .where(and(eq(account.providerId, provider), eq(account.accountId, accountId)));
  return row;
}

/** Another account already answers to this address: as its email, or as its email sign-in. */
async function emailHeldElsewhere(db: Database, email: string, userId?: string): Promise<boolean> {
  const notMe = userId === undefined ? undefined : ne(user.id, userId);
  const [byUser] = await db.select({ id: user.id }).from(user).where(and(eq(user.email, email), notMe));
  if (byUser) return true;
  const [byMethod] = await db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.providerId, "email"), eq(account.accountId, email), userId === undefined ? undefined : ne(account.userId, userId)));
  return byMethod !== undefined;
}

/**
 * The account this sign-in opens, made on first use. Never found by email alone: an address another account
 * already answers to is `email_in_use`, so a matching email can't hand over someone else's account.
 */
export async function accountFor(db: Database, identity: Identity): Promise<Result<string, AppError>> {
  const owner = await ownerOf(db, identity);
  if (owner) {
    if (identity.idToken) await db.update(account).set({ idToken: identity.idToken, updatedAt: new Date() }).where(eq(account.id, owner.id));
    return ok(owner.userId);
  }
  const { email } = identity;
  if (!email) return err({ code: "auth_required", message: "This sign-in didn't share a confirmed email" });
  if (await emailHeldElsewhere(db, email)) return err(emailInUse);
  const now = new Date();
  const userId = generateId();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(user).values({ id: userId, name: identity.name, email, emailVerified: true, image: identity.image, role: "user", createdAt: now, updatedAt: now });
      await tx.insert(account).values({
        id: generateId(),
        accountId: identity.accountId,
        providerId: identity.provider,
        userId,
        idToken: identity.idToken,
        createdAt: now,
        updatedAt: now,
      });
    });
  } catch (error) {
    // A concurrent first sign-in with the same address or identity got there first.
    if (isUniqueViolation(error)) return err(emailInUse);
    throw error;
  }
  return ok(userId);
}

/** Adds the sign-in to the account, replacing one it had from the same provider. */
export async function linkIdentity(db: Database, userId: string, identity: Identity): Promise<Result<SignInMethod[], AppError>> {
  try {
    return await inTransaction(db, async (tx) => {
      const owner = await ownerOf(tx, identity);
      if (owner && owner.userId !== userId) return err(linkedElsewhere);
      if (identity.provider === "email" && identity.email && (await emailHeldElsewhere(tx, identity.email, userId))) return err(linkedElsewhere);
      const now = new Date();
      if (owner) {
        if (identity.idToken) await tx.update(account).set({ idToken: identity.idToken, updatedAt: now }).where(eq(account.id, owner.id));
      } else {
        await tx.delete(account).where(and(eq(account.userId, userId), eq(account.providerId, identity.provider)));
        await tx.insert(account).values({
          id: generateId(),
          accountId: identity.accountId,
          providerId: identity.provider,
          userId,
          idToken: identity.idToken,
          createdAt: now,
          updatedAt: now,
        });
      }
      return ok(await signInMethods(tx, userId));
    });
  } catch (error) {
    if (isUniqueViolation(error)) return err(linkedElsewhere);
    throw error;
  }
}

/** Removing a provider the account doesn't have answers its methods as they are. */
export async function unlinkProvider(db: Database, userId: string, provider: SignInProvider): Promise<Result<SignInMethod[], AppError>> {
  return inTransaction(db, async (tx) => {
    // Locks the account's sign-ins, so two removals at once can't leave it with none.
    const rows = await tx.select({ providerId: account.providerId }).from(account).where(eq(account.userId, userId)).for("update");
    const removed = rows.filter((row) => row.providerId === provider).length;
    if (removed > 0) {
      if (removed === rows.length) return err(lastMethod);
      await tx.delete(account).where(and(eq(account.userId, userId), eq(account.providerId, provider)));
    }
    return ok(await signInMethods(tx, userId));
  });
}
