import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";

/**
 * Accounts that exercise the product without touching it, such as the one app-directory reviewers sign in to: their
 * spots, edits, videos and checks are stored but never queued, announced, decided or counted on the public map.
 */
export const testAccount = pgTable("test_account", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
