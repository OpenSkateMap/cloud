import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { oauthClient, user } from "./auth.ts";
import { quoted } from "./checks.ts";

export const CONNECT_DECISIONS = ["approved", "denied"] as const;

/**
 * "Approve on your phone": one pending OAuth authorization, shown in the browser as a short code that the signed-in
 * app approves or denies. Single use: the browser that holds `browser_secret_hash` claims the decision once.
 */
export const oauthConnectCode = pgTable(
  "oauth_connect_code",
  {
    code: text("code").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    /** The authorization request as Better Auth signed it for the login page. */
    oauthQuery: text("oauth_query").notNull(),
    scopes: text("scopes").array().notNull(),
    browserSecretHash: text("browser_secret_hash").notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    decision: text("decision", { enum: CONNECT_DECISIONS }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("oauth_connect_code_expires_idx").on(table.expiresAt),
    check("oauth_connect_code_decision_known", sql`${table.decision} is null or ${table.decision} in (${sql.raw(quoted(CONNECT_DECISIONS))})`),
    check(
      "oauth_connect_code_decision_shape",
      sql`(${table.decision} is null and ${table.userId} is null and ${table.decidedAt} is null and ${table.claimedAt} is null)
        or (${table.decision} is not null and ${table.userId} is not null and ${table.decidedAt} is not null)`,
    ),
  ],
);
