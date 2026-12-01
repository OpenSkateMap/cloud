import type { REJECT_REASONS, SPOT_REMOVAL_REASONS, VIDEO_REJECT_REASONS } from "@openskatemap/db/schema";

/** Every tunable number behind points, levels, streaks, spot checks and curator invitations. */
export const RULES = {
  points: {
    newSpot: 25,
    photo: 5,
    /** Per person and spot. */
    photosPerSpot: 3,
    /** Once per spot, to whoever's photos were its first approved. */
    firstPhotos: 10,
    video: 10,
    videosPerSpot: 2,
    factEdit: 5,
    /** One person's fact edits to one spot sent within this many days of a counted one count once. */
    factEditWindowDays: 7,
    check: 2,
    /** Paid checks per UTC day; also one per spot per UTC week. */
    checksPerDay: 5,
  },
  /** Then one more level every `stepAfter` past the last threshold. */
  levels: { thresholds: [0, 50, 150, 300, 600, 1000, 1500, 2500, 4000, 6000], stepAfter: 2000 },
  /** `weeksShown`: how many weeks, this one last, the stats spell out. */
  streak: { restWeekEvery: 4, maxRestWeeks: 2, weeksShown: 8 },
  /** A check made within this distance of the spot, with a fix at least this accurate, was made at the spot. */
  atSpot: { meters: 150, accuracyMeters: 100 },
  curators: {
    spotsNeeded: 10,
    progressFrom: 5,
    noRejectionsDays: 30,
    afterDeclineDays: 90,
    lapseDays: 90,
    /** The rejections an application card shows admins go back this far. */
    cardRejectionsDays: 90,
    /** Off until an app that can apply ships; its idempotency key is per person and city, so turning it on still sends it once. */
    invitePush: false,
  },
  /** The median time to a decision over this window, once there are enough decisions to mean something. */
  typicalReview: { days: 90, minDecisions: 5 },
  /** A takedown for these keeps the points (the spot is gone, nobody broke a rule); any other takes them back. */
  keepsPoints: ["unsafe_or_gone"] satisfies (typeof SPOT_REMOVAL_REASONS)[number][],
  /** Rejections that void the week they were sent in; any other rejection keeps it. */
  spam: {
    submission: ["not_a_spot"] satisfies (typeof REJECT_REASONS)[number][],
    video: ["not_skating", "inappropriate"] satisfies (typeof VIDEO_REJECT_REASONS)[number][],
  },
} as const;

const DAY_MS = 86_400_000;
const dayNumber = (date: Date) => Math.floor(date.getTime() / DAY_MS);
/** Monday-based week number: 1970-01-01 was a Thursday. */
export const weekNumber = (day: number) => Math.floor((day + 3) / 7);
export const weekOfDate = (date: string) => weekNumber(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
/** The Monday a week number starts on, as YYYY-MM-DD. */
export const weekStart = (week: number) => new Date((week * 7 - 3) * DAY_MS).toISOString().slice(0, 10);

export interface Earned {
  readonly newSpots: number;
  /** Already capped per spot. */
  readonly photos: number;
  readonly firstPhotoSpots: number;
  /** Already capped per spot. */
  readonly videos: number;
  readonly factEdits: number;
  readonly checks: number;
}

export function pointsFor(earned: Earned): number {
  const { points } = RULES;
  return (
    earned.newSpots * points.newSpot +
    earned.photos * points.photo +
    earned.firstPhotoSpots * points.firstPhotos +
    earned.videos * points.video +
    earned.factEdits * points.factEdit +
    earned.checks * points.check
  );
}

export function cappedPerSpot(rows: readonly { spotId: string; count: number }[], cap: number): number {
  const bySpot = new Map<string, number>();
  for (const { spotId, count } of rows) bySpot.set(spotId, (bySpot.get(spotId) ?? 0) + count);
  return [...bySpot.values()].reduce((sum, count) => sum + Math.min(count, cap), 0);
}

/** One person's approved fact edits: per spot, the first counts, then the next sent a full window after the last counted. */
export function countedFactEdits(edits: readonly { spotId: string; createdAt: Date }[]): number {
  const window = RULES.points.factEditWindowDays * DAY_MS;
  const lastCounted = new Map<string, number>();
  let count = 0;
  for (const { spotId, createdAt } of [...edits].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const last = lastCounted.get(spotId);
    if (last !== undefined && createdAt.getTime() - last < window) continue;
    lastCounted.set(spotId, createdAt.getTime());
    count += 1;
  }
  return count;
}

/** The ids of the paid ones among a person's confirmations made at the spot: one per spot per UTC week, a few a UTC day, oldest first. */
export function paidChecks(checks: readonly { id: string; spotId: string; createdAt: Date }[]): Set<string> {
  const paid = new Set<string>();
  const paidWeeks = new Set<string>();
  const perDay = new Map<number, number>();
  for (const { id, spotId, createdAt } of [...checks].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const day = dayNumber(createdAt);
    const spotWeek = `${spotId} ${weekNumber(day)}`;
    if (paidWeeks.has(spotWeek) || (perDay.get(day) ?? 0) >= RULES.points.checksPerDay) continue;
    paidWeeks.add(spotWeek);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
    paid.add(id);
  }
  return paid;
}

export interface Level {
  readonly level: number;
  readonly levelPoints: number;
  readonly nextLevelPoints: number;
}

export function levelFor(points: number): Level {
  const { thresholds, stepAfter } = RULES.levels;
  const last = thresholds[thresholds.length - 1] ?? 0;
  if (points >= last) {
    const past = Math.floor((points - last) / stepAfter);
    return { level: thresholds.length + past, levelPoints: last + past * stepAfter, nextLevelPoints: last + (past + 1) * stepAfter };
  }
  const index = thresholds.findLastIndex((threshold) => points >= threshold);
  return { level: index + 1, levelPoints: thresholds[index] ?? 0, nextLevelPoints: thresholds[index + 1] ?? last };
}

/** counted: something sent; rest: missed but covered by a banked rest week; missed: nothing, nothing banked; open: this week, nothing yet. */
export const WEEK_STATES = ["counted", "rest", "missed", "open"] as const;
export type WeekState = (typeof WEEK_STATES)[number];

export interface Streak {
  readonly streakWeeks: number;
  readonly bestStreakWeeks: number;
  readonly totalWeeks: number;
  readonly thisWeekCounted: boolean;
  readonly restWeeks: number;
  /** The last `RULES.streak.weeksShown` weeks, oldest first, this one last. */
  readonly weeks: { start: string; state: WeekState }[];
}

/**
 * Weeks are week numbers. A missed week spends a banked rest week, which keeps the run without adding to it; one is
 * banked for every few counted weeks in a row. This week is still open, so missing it so far breaks nothing. One walk
 * decides every number and every week's state, so they always agree.
 */
export function streakOf(countedWeeks: readonly number[], thisWeek: number): Streak {
  const counted = new Set(countedWeeks.filter((week) => week <= thisWeek));
  const { restWeekEvery, maxRestWeeks, weeksShown } = RULES.streak;
  const states = new Map<number, WeekState>();
  let run = 0;
  let best = 0;
  let inARow = 0;
  let rest = 0;
  const count = (week: number) => {
    states.set(week, "counted");
    run += 1;
    inARow += 1;
    best = Math.max(best, run);
    if (inARow % restWeekEvery === 0) rest = Math.min(maxRestWeeks, rest + 1);
  };
  for (let week = Math.min(...counted); week < thisWeek; week += 1) {
    if (counted.has(week)) {
      count(week);
    } else if (rest > 0) {
      states.set(week, "rest");
      rest -= 1;
      inARow = 0;
    } else {
      run = 0;
      inARow = 0;
    }
  }
  if (counted.has(thisWeek)) count(thisWeek);
  else states.set(thisWeek, "open");
  const weeks = Array.from({ length: weeksShown }, (_, index) => {
    const week = thisWeek - weeksShown + 1 + index;
    return { start: weekStart(week), state: states.get(week) ?? "missed" };
  });
  return { streakWeeks: run, bestStreakWeeks: best, totalWeeks: counted.size, thisWeekCounted: counted.has(thisWeek), restWeeks: rest, weeks };
}
