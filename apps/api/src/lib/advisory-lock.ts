import type { Database } from "@openskatemap/db";
import { sql } from "drizzle-orm";

type LockScope = "spot-condition" | "curator";

/** Holds until the transaction ends. Two-key locks never collide with the one-key lock spot versions take (0003). */
export async function lockFor(tx: Database, scope: LockScope, id: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${scope}), hashtext(${id}))`);
}
