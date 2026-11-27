import { sql } from "drizzle-orm";
import { bigint, check, index, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { quoted } from "./checks.ts";
import { city, spot } from "./spots.ts";
import { submission } from "./submissions.ts";
import { spotVideo } from "./videos.ts";

export const REVIEW_ACTIONS = ["approve", "reject", "undo", "remove", "restore"] as const;
/** script: `grant-editor`, kept until revoked. application: an admin approved it, and it lapses after a quiet spell. */
export const CITY_EDITOR_GRANTS = ["script", "application"] as const;
export const CURATOR_APPLICATION_STATUSES = ["pending", "approved", "declined"] as const;

export const cityEditor = pgTable(
  "city_editor",
  {
    cityId: text("city_id")
      .notNull()
      .references(() => city.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    grantedBy: text("granted_by").references(() => user.id, { onDelete: "set null" }),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
    grantedVia: text("granted_via", { enum: CITY_EDITOR_GRANTS }).notNull().default("script"),
  },
  (table) => [
    primaryKey({ columns: [table.cityId, table.userId] }),
    index("city_editor_user_idx").on(table.userId),
    check("city_editor_granted_via_known", sql`${table.grantedVia} in (${sql.raw(quoted(CITY_EDITOR_GRANTS))})`),
  ],
);

export const curatorApplication = pgTable(
  "curator_application",
  {
    id: text("id").primaryKey().default(sql`uuidv7()::text`),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    cityId: text("city_id")
      .notNull()
      .references(() => city.id, { onDelete: "cascade" }),
    status: text("status", { enum: CURATOR_APPLICATION_STATUSES }).notNull().default("pending"),
    note: text("note").notNull().default(""),
    decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("curator_application_pending_unique").on(table.userId, table.cityId).where(sql`${table.status} = 'pending'`),
    index("curator_application_pending_idx").on(table.createdAt).where(sql`${table.status} = 'pending'`),
    index("curator_application_user_idx").on(table.userId, table.cityId),
    index("curator_application_decided_by_idx").on(table.decidedBy).where(sql`${table.decidedBy} is not null`),
    check("curator_application_status_known", sql`${table.status} in (${sql.raw(quoted(CURATOR_APPLICATION_STATUSES))})`),
    check("curator_application_decided", sql`(${table.status} = 'pending') = (${table.decidedAt} is null)`),
    check("curator_application_note_length", sql`char_length(${table.note}) <= 500`),
  ],
);

export const reviewEvent = pgTable(
  "review_event",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    submissionId: text("submission_id").references(() => submission.id, { onDelete: "cascade" }),
    videoId: text("video_id").references(() => spotVideo.id, { onDelete: "cascade" }),
    spotId: text("spot_id").references(() => spot.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    action: text("action", { enum: REVIEW_ACTIONS }).notNull(),
    details: jsonb("details").notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Each row has exactly one subject, so each is indexed only where it's set.
    index("review_event_submission_idx").on(table.submissionId).where(sql`${table.submissionId} is not null`),
    index("review_event_video_idx").on(table.videoId).where(sql`${table.videoId} is not null`),
    index("review_event_spot_idx").on(table.spotId).where(sql`${table.spotId} is not null`),
    index("review_event_actor_idx").on(table.actorId),
    check("review_event_one_subject", sql`num_nonnulls(${table.submissionId}, ${table.videoId}, ${table.spotId}) = 1`),
    check("review_event_action_known", sql`${table.action} in (${sql.raw(quoted(REVIEW_ACTIONS))})`),
  ],
);
