import type { Database } from "@openskatemap/db";
import { testAccount, user } from "@openskatemap/db/schema";
import { and, eq, exists, type AnyColumn, type SQL, sql } from "drizzle-orm";

/** SQL: whether `userId` is a test account, whose contributions stay out of every queue, notice and public count. */
export const byTestAccount = (userId: AnyColumn | SQL) => sql<boolean>`exists (select 1 from ${testAccount} where ${testAccount.userId} = ${userId})`;

export const notByTestAccount = (userId: AnyColumn | SQL) => sql<boolean>`not ${byTestAccount(userId)}`;

export async function isTestAccount(db: Database, userId: string): Promise<boolean> {
  return (await db.$count(testAccount, eq(testAccount.userId, userId))) > 0;
}

/** The test account with this email, if there is one: only test accounts can ever be signed in to with a password. */
export async function testAccountByEmail(db: Database, email: string): Promise<{ id: string; name: string } | undefined> {
  const [row] = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(and(eq(user.email, email), exists(db.select({ one: sql`1` }).from(testAccount).where(eq(testAccount.userId, user.id)))));
  return row;
}
