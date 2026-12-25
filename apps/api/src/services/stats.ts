import type { Database } from "@openskatemap/db";
import { reviewEvent, SPOT_EDIT_FIELDS, spot, spotCheck, spotVideo, submission } from "@openskatemap/db/schema";
import { type AnyColumn, and, arrayOverlaps, asc, count, eq, inArray, type SQL, sql } from "drizzle-orm";
import { cappedPerSpot, countedFactEdits, type Earned, levelFor, pointsFor, RULES, streakOf, weekOfDate } from "../lib/contribution-rules.ts";
import type { ContributorStats } from "../lib/contributor-schemas.ts";
import type { AppError } from "../lib/errors.ts";
import { errorSummary } from "../lib/log.ts";
import { err, ok, type Result } from "../lib/result.ts";
import { decisionOnOthers } from "./review.ts";
import { isPrivateSubmission } from "./submissions.ts";
import { paidCheckIds, stillPays } from "./spot-checks.ts";

const factFields = SPOT_EDIT_FIELDS.filter((field) => field !== "photos");

/** `typicalReviewHours` is everyone's, so the caller may share one answer between requests. */
export async function contributorStats(
  db: Database,
  userId: string,
  timeZone: string,
  typicalReviewHours: () => Promise<number | null>,
): Promise<Result<ContributorStats, AppError>> {
  const weeks = await activityWeeks(db, userId, timeZone);
  if (weeks.isErr()) return err(weeks.error);
  const points = pointsFor(await earnedBy(db, userId));
  const { counted, thisWeek, checksSent } = weeks.value;
  return ok({ points, ...levelFor(points), ...streakOf(counted, thisWeek), checksSent, typicalReviewHours: await typicalReviewHours() });
}

/** SQL: decided by someone other than its sender; nobody earns from approving their own. */
const decidedByOthers = (reviewedBy: AnyColumn, submittedBy: AnyColumn) => sql`${reviewedBy} is distinct from ${submittedBy}`;

export async function earnedBy(db: Database, userId: string): Promise<Earned> {
  const approved = await db
    .select({
      kind: submission.kind,
      spotId: spot.id,
      photos: submission.approvedPhotoCount,
      changesFacts: arrayOverlaps(submission.changedFields, factFields),
      createdAt: submission.createdAt,
    })
    .from(submission)
    .innerJoin(spot, eq(spot.id, submission.spotId))
    .where(and(eq(submission.submittedBy, userId), eq(submission.status, "approved"), decidedByOthers(submission.reviewedBy, submission.submittedBy), stillPays));

  // The bonus is the spot's, once: whoever's approved photos were its first, earliest decision first.
  const firsts = db
    .selectDistinctOn([submission.spotId], { submittedBy: submission.submittedBy })
    .from(submission)
    .innerJoin(spot, eq(spot.id, submission.spotId))
    .where(
      and(
        eq(submission.status, "approved"),
        submission.firstPhotos,
        decidedByOthers(submission.reviewedBy, submission.submittedBy),
        stillPays,
        inArray(
          submission.spotId,
          db.select({ spotId: submission.spotId }).from(submission).where(and(eq(submission.submittedBy, userId), submission.firstPhotos)),
        ),
      ),
    )
    .orderBy(submission.spotId, asc(submission.reviewedAt), asc(submission.id))
    .as("firsts");
  const [bonus] = await db.select({ spots: count() }).from(firsts).where(eq(firsts.submittedBy, userId));

  const videos = await db
    .select({ spotId: spotVideo.spotId, count: count() })
    .from(spotVideo)
    .innerJoin(spot, eq(spot.id, spotVideo.spotId))
    .where(and(eq(spotVideo.submittedBy, userId), eq(spotVideo.status, "approved"), decidedByOthers(spotVideo.reviewedBy, spotVideo.submittedBy), stillPays))
    .groupBy(spotVideo.spotId);

  return {
    newSpots: approved.filter((row) => row.kind === "new_spot").length,
    photos: cappedPerSpot(approved.map((row) => ({ spotId: row.spotId, count: row.photos })), RULES.points.photosPerSpot),
    firstPhotoSpots: bonus?.spots ?? 0,
    videos: cappedPerSpot(videos, RULES.points.videosPerSpot),
    factEdits: countedFactEdits(approved.filter((row) => row.kind === "edit_spot" && row.changesFacts)),
    checks: (await paidCheckIds(db, userId)).size,
  };
}

// 22023: a zone Intl knows but Postgres's tz database doesn't (US/Pacific-New).
const isUnknownZone = (error: unknown) => errorSummary(error).code === "22023";
const weekIn = (timeZone: string, at: SQL) => sql`to_char(date_trunc('week', ${at} at time zone ${timeZone}), 'YYYY-MM-DD')`;
const spamRejected = (status: SQL, reason: SQL, reasons: readonly string[]) =>
  sql`(${status} = 'rejected' and ${reason} in (${sql.join(reasons.map((value) => sql`${value}`), sql`, `)}))`;

/**
 * Weeks (Monday to Sunday in `timeZone`) with a send, kept even if it's rejected later unless as spam; a check made at a
 * spot; or a decision on someone else's change. `checksSent` is every check, read in the same trip.
 */
export async function activityWeeks(db: Database, userId: string, timeZone: string): Promise<Result<{ counted: number[]; thisWeek: number; checksSent: number }, AppError>> {
  const sentAt = sql.raw("sent_at");
  const query = db.execute<{ this_week: string; checks_sent: number; weeks: string[] }>(sql`
    select ${weekIn(timeZone, sql`now()`)} as this_week, (select count(*)::int from ${spotCheck} where ${spotCheck.userId} = ${userId}) as checks_sent, array(
      select distinct ${weekIn(timeZone, sentAt)} from (
        select ${submission.createdAt} as sent_at from ${submission}
        where ${submission.submittedBy} = ${userId} and not ${isPrivateSubmission}
          and not ${spamRejected(sql`${submission.status}`, sql`${submission.rejectReason}`, RULES.spam.submission)}
        union all
        select ${spotVideo.createdAt} from ${spotVideo}
        where ${spotVideo.submittedBy} = ${userId} and not ${spamRejected(sql`${spotVideo.status}`, sql`${spotVideo.rejectReason}`, RULES.spam.video)}
        union all
        select ${spotCheck.createdAt} from ${spotCheck} where ${spotCheck.userId} = ${userId} and ${spotCheck.atSpot}
        union all
        select ${reviewEvent.createdAt} from ${reviewEvent} where ${decisionOnOthers(userId)}
      ) sends
    ) as weeks`);
  let result: Awaited<typeof query>;
  try {
    result = await query;
  } catch (error) {
    if (isUnknownZone(error)) return err({ code: "validation_failed", message: "Unknown time zone" });
    throw error;
  }
  const [row] = result.rows;
  if (!row) throw new Error("The weeks query returns one row");
  return ok({ counted: row.weeks.map(weekOfDate), thisWeek: weekOfDate(row.this_week), checksSent: row.checks_sent });
}

// shortcut: reads every decision of the window on each call; keep a daily figure when the tables grow.
export async function typicalReviewHours(db: Database): Promise<number | null> {
  const { days, minDecisions } = RULES.typicalReview;
  const since = sql`now() - make_interval(days => ${days})`;
  const result = await db.execute<{ decisions: number; seconds: number | null }>(sql`
    select count(*)::int as decisions, percentile_cont(0.5) within group (order by extract(epoch from reviewed_at - created_at)) as seconds from (
      select ${submission.createdAt} as created_at, ${submission.reviewedAt} as reviewed_at from ${submission}
      where ${submission.status} <> 'pending' and ${submission.reviewedAt} > ${since} and ${decidedByOthers(submission.reviewedBy, submission.submittedBy)}
      union all
      select ${spotVideo.createdAt}, ${spotVideo.reviewedAt} from ${spotVideo}
      where ${spotVideo.status} <> 'pending' and ${spotVideo.reviewedAt} > ${since} and ${decidedByOthers(spotVideo.reviewedBy, spotVideo.submittedBy)}
    ) decided`);
  const [row] = result.rows;
  if (!row || row.decisions < minDecisions || row.seconds === null) return null;
  return Math.round((Number(row.seconds) / 3600) * 10) / 10;
}
