import { z } from "@hono/zod-openapi";
import { CURATOR_APPLICATION_STATUSES } from "@openskatemap/db/schema";
import { RULES, WEEK_STATES } from "./contribution-rules.ts";
import { IdSchema } from "./spot-schemas.ts";

const count = z.int().min(0);

export const StatsWeekSchema = z
  .object({
    start: z.iso.date().openapi({ description: "The week's Monday in `timeZone`", example: "2026-11-23" }),
    state: z.enum(WEEK_STATES).openapi("StatsWeekState", {
      description:
        "counted: something sent, checked at a spot or decided; rest: missed, but a banked rest week kept the run; missed: neither; open: this week, nothing yet (it turns counted once something is sent)",
    }),
  })
  .openapi("StatsWeek");

export const ContributorStatsSchema = z
  .object({
    points: count.openapi({ description: "Earned only by what curators put on the map (and checks made at spots); taken back if a spot comes down for breaking a rule" }),
    level: z.int().min(1),
    levelPoints: count.openapi({ description: "Where the current level starts" }),
    nextLevelPoints: count.openapi({ description: "Where the next level starts; there's always one" }),
    streakWeeks: count.openapi({ description: "Weeks in a row with something sent, ending this week if it counts yet, else last week. Weeks a rest week covered keep the run but aren't counted" }),
    bestStreakWeeks: count,
    totalWeeks: count.openapi({ description: "Every week that ever counted" }),
    thisWeekCounted: z.boolean().openapi({ description: "Something sent this week (Monday to Sunday in `timeZone`)" }),
    restWeeks: count.openapi({ description: "Rest weeks banked now: one for every 4 weeks in a row, at most 2; a missed week spends one by itself" }),
    checksSent: count.optional().openapi({ description: "Every spot check you've sent, whatever you answered and wherever you were" }),
    weeks: z.array(StatsWeekSchema).optional().openapi({
      description: `The last ${RULES.streak.weeksShown} weeks, oldest first, this week last, by the same rules as \`streakWeeks\` and \`restWeeks\``,
    }),
    typicalReviewHours: z.number().min(0).nullable().openapi({ description: "Median hours from sending to a curator's decision over the last 90 days, everyone's; null with too few decisions" }),
  })
  .openapi("ContributorStats");

export type ContributorStats = z.infer<typeof ContributorStatsSchema>;

const ZONE_NAME = /^[A-Za-z][\w+-]*(\/[\w+-]+)*$/;

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

// IANA names only: Postgres reads a bare offset like "+05:30" with POSIX's inverted sign.
export const TimeZoneSchema = z
  .string()
  .max(64)
  .regex(ZONE_NAME)
  .refine(isTimeZone, "Unknown time zone")
  .openapi({ description: "An IANA time zone, e.g. Europe/Lisbon; weeks run Monday to Sunday in it", example: "Europe/Lisbon" });

const cityFields = {
  cityId: z.string(),
  cityName: z.string(),
  spotsOnMap: count.openapi({ description: "Your approved new spots in the city that are on the map" }),
};

export const CuratorInviteSchema = z
  .object(cityFields)
  .openapi("CuratorInvite", { description: "You can apply to curate this city: the one where you have the most spots on the map, if several" });

export const CuratorProgressSchema = z
  .object({ ...cityFields, needed: count.openapi({ description: "How many spots on the map make you eligible to apply" }) })
  .openapi("CuratorProgress", { description: "On the way to curating a city: at least 5 spots there, short of `needed`, and not its curator yet" });

export const CuratorApplicationStatusSchema = z.enum(CURATOR_APPLICATION_STATUSES).openapi("CuratorApplicationStatus");

export const CuratorApplicationSchema = z
  .object({
    id: z.string(),
    cityId: z.string(),
    cityName: z.string(),
    status: CuratorApplicationStatusSchema,
    note: z.string(),
    createdAt: z.iso.datetime(),
    decidedAt: z.iso.datetime().nullable(),
  })
  .openapi("CuratorApplication");

export const CuratorApplicationDraftSchema = z
  .object({
    cityId: IdSchema,
    note: z.string().trim().max(500).default("").openapi({ description: "For the admins: why you'd like to, what you know about the city's spots" }),
  })
  .openapi("CuratorApplicationDraft");

export const CuratorApplicationCardSchema = z
  .object({
    id: z.string(),
    applicant: z.object({ id: z.string(), name: z.string(), username: z.string().nullable() }),
    city: z.object({ id: z.string(), name: z.string() }),
    spotsOnMap: count,
    rejectsLast90Days: count.openapi({ description: "Their spots, edits and videos curators or admins rejected in the last 90 days (not spot owners)" }),
    note: z.string(),
    createdAt: z.iso.datetime(),
  })
  .openapi("CuratorApplicationCard");

export type CuratorInvite = z.infer<typeof CuratorInviteSchema>;
export type CuratorProgress = z.infer<typeof CuratorProgressSchema>;
export type CuratorApplication = z.infer<typeof CuratorApplicationSchema>;
export type CuratorApplicationCard = z.infer<typeof CuratorApplicationCardSchema>;
