import { sql } from "drizzle-orm";
import { boolean, check, date, index, pgTable, real, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { quoted } from "./checks.ts";
import { spot } from "./spots.ts";

/** skateable and visited only confirm the spot; knobbed and gone send its condition to curators as an edit. */
export const SPOT_CHECK_ANSWERS = ["skateable", "visited", "knobbed", "gone"] as const;

export const spotCheck = pgTable(
  "spot_check",
  {
    id: text("id").primaryKey().default(sql`uuidv7()::text`),
    spotId: text("spot_id")
      .notNull()
      .references(() => spot.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    answer: text("answer", { enum: SPOT_CHECK_ANSWERS }).notNull(),
    /** The accuracy in metres the phone reported for its location, which is used once for `at_spot` and never stored. */
    accuracy: real("accuracy"),
    /** Decided at the check from its distance to the spot and its accuracy; only these are paid or keep a streak. */
    atSpot: boolean("at_spot").notNull().default(false),
    /** The UTC day it's for: one check per rider, spot and day, and a repeat replaces it. */
    day: date("day")
      .notNull()
      .default(sql`(now() at time zone 'UTC')::date`),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("spot_check_daily").on(table.spotId, table.userId, table.day),
    index("spot_check_user_idx").on(table.userId, table.createdAt),
    check("spot_check_answer_known", sql`${table.answer} in (${sql.raw(quoted(SPOT_CHECK_ANSWERS))})`),
    check("spot_check_accuracy", sql`${table.accuracy} is null or ${table.accuracy} >= 0`),
    check("spot_check_at_spot", sql`not ${table.atSpot} or ${table.accuracy} is not null`),
  ],
);
