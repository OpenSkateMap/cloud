import type { Database } from "@openskatemap/db";
import { spot, spotCheck, submission } from "@openskatemap/db/schema";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { lockFor } from "../lib/advisory-lock.ts";
import { paidChecks, RULES } from "../lib/contribution-rules.ts";
import type { AppError } from "../lib/errors.ts";
import { type Attempt, err, ok, type Result, safeTry } from "../lib/result.ts";
import type { SpotCheck, SpotCheckDraft } from "../lib/spot-schemas.ts";
import type { Submission } from "../lib/submission-schemas.ts";
import { inTransaction } from "../lib/transaction.ts";
import { isEditableSpot, saveSpotEdit } from "./spot-edits.ts";
import { notByTestAccount } from "./test-accounts.ts";

const REPORTED_CONDITION: Partial<Record<SpotCheck["answer"], Submission["condition"]>> = { knobbed: "knobbed", gone: "demolished" };
const REPORT_NOTE = "Reported in a spot check";

/** SQL, beside a spot: what was added to it still pays (on the map, or taken down for being gone rather than for a rule). */
export const stillPays = and(eq(spot.visibility, "public"), or(eq(spot.status, "published"), inArray(spot.removalReason, [...RULES.keepsPoints])));

/**
 * Stores the day's check; knobbed or gone becomes a condition edit for curators, unless one is already waiting. Both
 * happen under the spot's condition lock, which every writer of a condition edit takes, so two never both see none.
 */
export async function saveSpotCheck(
  db: Database,
  reporterId: string,
  spotId: string,
  { answer, latitude, longitude, accuracy }: SpotCheckDraft,
): Promise<Result<{ check: SpotCheck; edit: Submission | undefined }, AppError>> {
  // Privacy: the location only decides `at_spot` here and is never stored.
  const near =
    latitude === undefined || longitude === undefined || accuracy === undefined || accuracy > RULES.atSpot.accuracyMeters
      ? sql<boolean>`false`
      : sql<boolean>`ST_DWithin(${spot.location}::geography, ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography, ${RULES.atSpot.meters})`;
  const written = await inTransaction(db, (tx) => safeTry(async function* (): Attempt<{ saved: typeof spotCheck.$inferSelect; edit: Submission | undefined }, AppError> {
    await lockFor(tx, "spot-condition", spotId);
    const [target] = await tx.select({ condition: spot.condition, near }).from(spot).where(and(eq(spot.id, spotId), isEditableSpot));
    if (!target) return err({ code: "not_found", message: "No such spot" });

    const [saved] = await tx
      .insert(spotCheck)
      .values({ spotId, userId: reporterId, answer, accuracy: accuracy ?? null, atSpot: target.near })
      .onConflictDoUpdate({
        target: [spotCheck.spotId, spotCheck.userId, spotCheck.day],
        set: {
          answer: sql`excluded.answer`,
          accuracy: sql`excluded.accuracy`,
          atSpot: sql`excluded.at_spot`,
          // A plain resend keeps its time, so it can't move ahead of the day's other checks for pay.
          createdAt: sql`case when ${spotCheck.answer} = excluded.answer and ${spotCheck.atSpot} = excluded.at_spot then ${spotCheck.createdAt} else excluded.created_at end`,
        },
      })
      .returning();
    if (!saved) return err({ code: "internal_error", message: "The check was not saved" });

    const condition = REPORTED_CONDITION[answer];
    if (condition === undefined || condition === target.condition || (await otherReportWaiting(tx, spotId, saved.id))) return ok({ saved, edit: undefined });
    // The check's id is the edit's: a repeat the same day lands on the same edit, as an outbox retry would.
    const edit = yield* await saveSpotEdit(tx, reporterId, saved.id, { spotId, changes: { condition }, photos: [], note: REPORT_NOTE });
    return ok({ saved, edit });
  }));
  if (written.isErr()) return err(written.error);
  const { saved, edit } = written.value;
  const check = {
    id: saved.id,
    spotId,
    answer: saved.answer,
    createdAt: saved.createdAt.toISOString(),
    atSpot: saved.atSpot,
    counted: (await paidCheckIds(db, reporterId)).has(saved.id),
    editId: edit?.id ?? null,
    editStatus: edit?.status ?? null,
  };
  return ok({ check, edit });
}

/** SQL: a check that confirms its spot (still skateable, or was here). */
export const confirms = inArray(spotCheck.answer, ["skateable", "visited"]);

/** The person's checks that earn points, of spots that still pay. */
export async function paidCheckIds(db: Database, userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: spotCheck.id, spotId: spotCheck.spotId, createdAt: spotCheck.createdAt })
    .from(spotCheck)
    .innerJoin(spot, eq(spot.id, spotCheck.spotId))
    .where(and(eq(spotCheck.userId, userId), spotCheck.atSpot, confirms, stillPays));
  return paidChecks(rows);
}

const otherReportWaiting = async (db: Database, spotId: string, checkId: string) =>
  (await db.$count(
    submission,
    and(
      eq(submission.spotId, spotId),
      eq(submission.kind, "edit_spot"),
      eq(submission.status, "pending"),
      sql`'condition' = any(${submission.changedFields})`,
      ne(submission.id, checkId),
      notByTestAccount(submission.submittedBy),
    ),
  )) > 0;

export type CheckSummary = { lastCheckedAt: string | null; checksLast30Days: number; myLastCheckedAt: string | null };

export const noChecks: CheckSummary = { lastCheckedAt: null, checksLast30Days: 0, myLastCheckedAt: null };

/** Each spot's confirmations, and the viewer's own last check of it (any answer). */
export async function checkSummaries(db: Database, viewerId: string, spotIds: readonly string[]): Promise<Map<string, CheckSummary>> {
  if (spotIds.length === 0) return new Map();
  const mine = eq(spotCheck.userId, viewerId);
  const counted = and(confirms, notByTestAccount(spotCheck.userId));
  const rows = await db
    .select({
      spotId: spotCheck.spotId,
      lastCheckedAt: sql<Date | null>`max(${spotCheck.createdAt}) filter (where ${counted})`.mapWith(spotCheck.createdAt),
      checksLast30Days: sql<number>`count(*) filter (where ${counted} and ${spotCheck.createdAt} > now() - interval '30 days')`.mapWith(Number),
      myLastCheckedAt: sql<Date | null>`max(${spotCheck.createdAt}) filter (where ${mine})`.mapWith(spotCheck.createdAt),
    })
    .from(spotCheck)
    .where(and(inArray(spotCheck.spotId, [...spotIds]), or(counted, mine)))
    .groupBy(spotCheck.spotId);
  return new Map(
    rows.map(({ spotId, lastCheckedAt, checksLast30Days, myLastCheckedAt }) => [
      spotId,
      { lastCheckedAt: lastCheckedAt?.toISOString() ?? null, checksLast30Days, myLastCheckedAt: myLastCheckedAt?.toISOString() ?? null },
    ]),
  );
}
