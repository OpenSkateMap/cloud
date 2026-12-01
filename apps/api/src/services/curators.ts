import type { Database } from "@openskatemap/db";
import { city, cityEditor, curatorApplication, profile, reviewEvent, spot, spotVideo, submission, user } from "@openskatemap/db/schema";
import { and, asc, count, desc, eq, type SQL, sql } from "drizzle-orm";
import type { CurrentUser } from "../env.ts";
import { lockFor } from "../lib/advisory-lock.ts";
import { logFailure } from "../lib/log.ts";
import { RULES } from "../lib/contribution-rules.ts";
import type { CuratorApplication, CuratorApplicationCard, CuratorInvite, CuratorProgress } from "../lib/contributor-schemas.ts";
import type { AppError } from "../lib/errors.ts";
import { err, ok, type Result } from "../lib/result.ts";
import { inTransaction, isUniqueViolation } from "../lib/transaction.ts";
import { decisionOnOthers } from "./review.ts";

const days = (count: number) => sql`now() - make_interval(days => ${count})`;
const { spotsNeeded, progressFrom, noRejectionsDays, afterDeclineDays, lapseDays, cardRejectionsDays } = RULES.curators;

/** SQL: `person`'s approved new spots that are on the map, beside a joined `spot`. */
const spotsOnMapBy = (person: SQL | string) =>
  and(
    sql`${submission.submittedBy} = ${person}`,
    eq(submission.kind, "new_spot"),
    eq(submission.status, "approved"),
    eq(spot.status, "published"),
    eq(spot.visibility, "public"),
  );

/** SQL, beside a rejected row: a spot's owner turned down a change to their own spot, which says nothing about its sender. */
const byOwner = (subject: SQL, reviewedBy: SQL) =>
  sql`exists (select 1 from ${reviewEvent} where ${subject} and ${reviewEvent.action} = 'reject' and ${reviewEvent.actorId} = ${reviewedBy} and ${reviewEvent.details} ->> 'as' = 'owner')`;

/** SQL: how many of `person`'s spots, edits and videos curators or admins rejected since `since`. */
const rejectionsSince = (person: SQL | typeof user.id | string, since: SQL) => sql<number>`(
  (select count(*) from ${submission} where ${submission.submittedBy} = ${person} and ${submission.status} = 'rejected' and ${submission.reviewedAt} > ${since}
    and not ${byOwner(sql`${reviewEvent.submissionId} = ${submission.id}`, sql`${submission.reviewedBy}`)})
  + (select count(*) from ${spotVideo} where ${spotVideo.submittedBy} = ${person} and ${spotVideo.status} = 'rejected' and ${spotVideo.reviewedAt} > ${since}
    and not ${byOwner(sql`${reviewEvent.videoId} = ${spotVideo.id}`, sql`${spotVideo.reviewedBy}`)})
)`.mapWith(Number);

interface CityStanding {
  readonly cityId: string;
  readonly cityName: string;
  readonly spotsOnMap: number;
  readonly eligible: boolean;
  readonly curates: boolean;
}

/** Each city with someone's spots on the map, most spots first, and whether they may apply to curate it. */
async function standing(db: Database, person: CurrentUser): Promise<CityStanding[]> {
  if (person.role === "admin") return [];
  const spotsOnMap = count();
  const rows = await db
    .select({
      cityId: city.id,
      cityName: city.name,
      spotsOnMap,
      curates: sql<boolean>`exists (select 1 from ${cityEditor} where ${cityEditor.cityId} = ${city.id} and ${cityEditor.userId} = ${person.id})`,
      applied: sql<boolean>`exists (
        select 1 from ${curatorApplication} where ${curatorApplication.cityId} = ${city.id} and ${curatorApplication.userId} = ${person.id}
          and (${curatorApplication.status} = 'pending' or (${curatorApplication.status} = 'declined' and ${curatorApplication.decidedAt} > ${days(afterDeclineDays)}))
      )`,
      rejectedLately: sql<boolean>`${rejectionsSince(person.id, days(noRejectionsDays))} > 0`,
    })
    .from(submission)
    .innerJoin(spot, eq(spot.id, submission.spotId))
    .innerJoin(city, eq(city.id, spot.cityId))
    .where(spotsOnMapBy(person.id))
    .groupBy(city.id)
    .orderBy(desc(spotsOnMap), asc(city.name));
  return rows.map(({ applied, rejectedLately, ...row }) => ({ ...row, eligible: row.spotsOnMap >= spotsNeeded && !row.curates && !applied && !rejectedLately }));
}

export async function curatorStanding(db: Database, person: CurrentUser): Promise<{ curatorInvite: CuratorInvite | null; curatorProgress: CuratorProgress | null }> {
  const cities = await standing(db, person);
  const invite = cities.find((row) => row.eligible);
  const progress = cities.find((row) => !row.curates && row.spotsOnMap >= progressFrom && row.spotsOnMap < spotsNeeded);
  const place = ({ cityId, cityName, spotsOnMap }: CityStanding) => ({ cityId, cityName, spotsOnMap });
  return {
    curatorInvite: invite ? place(invite) : null,
    curatorProgress: progress ? { ...place(progress), needed: spotsNeeded } : null,
  };
}

/** The city an approval just made `person` eligible for, the moment their spots there reach the mark. */
export async function newlyEligibleCity(db: Database, person: CurrentUser, cityId: string): Promise<CuratorInvite | undefined> {
  const row = (await standing(db, person)).find((city) => city.cityId === cityId);
  return row?.eligible && row.spotsOnMap === spotsNeeded ? { cityId: row.cityId, cityName: row.cityName, spotsOnMap: row.spotsOnMap } : undefined;
}

const applicationColumns = {
  id: curatorApplication.id,
  userId: curatorApplication.userId,
  cityId: curatorApplication.cityId,
  cityName: city.name,
  status: curatorApplication.status,
  note: curatorApplication.note,
  createdAt: curatorApplication.createdAt,
  decidedAt: curatorApplication.decidedAt,
};

async function loadApplication(db: Database, id: string) {
  const [row] = await db.select(applicationColumns).from(curatorApplication).innerJoin(city, eq(city.id, curatorApplication.cityId)).where(eq(curatorApplication.id, id));
  return row;
}

const toApplication = ({ userId: _, createdAt, decidedAt, ...row }: NonNullable<Awaited<ReturnType<typeof loadApplication>>>): CuratorApplication => ({
  ...row,
  createdAt: createdAt.toISOString(),
  decidedAt: decidedAt?.toISOString() ?? null,
});

const notEligible: AppError = { code: "conflict", message: "You can't apply to curate this city now" };

export async function applyToCurate(db: Database, person: CurrentUser, { cityId, note }: { cityId: string; note: string }): Promise<Result<CuratorApplication, AppError>> {
  const eligible = (await standing(db, person)).some((row) => row.cityId === cityId && row.eligible);
  if (!eligible) return err(notEligible);
  try {
    const [created] = await db.insert(curatorApplication).values({ userId: person.id, cityId, note }).returning({ id: curatorApplication.id });
    const saved = created && (await loadApplication(db, created.id));
    return saved ? ok(toApplication(saved)) : err({ code: "internal_error", message: "The application could not be read back" });
  } catch (error) {
    if (isUniqueViolation(error)) return err(notEligible);
    throw error;
  }
}

export async function pendingApplications(db: Database, limit: number): Promise<CuratorApplicationCard[]> {
  const rows = await db
    .select({
      id: curatorApplication.id,
      applicant: { id: user.id, name: user.name, username: profile.username },
      city: { id: city.id, name: city.name },
      spotsOnMap: sql<number>`(
        select count(*) from ${submission} join ${spot} on ${spot.id} = ${submission.spotId}
        where ${spotsOnMapBy(sql`${curatorApplication.userId}`)} and ${spot.cityId} = ${curatorApplication.cityId}
      )`.mapWith(Number),
      rejectsLast90Days: rejectionsSince(user.id, days(cardRejectionsDays)),
      note: curatorApplication.note,
      createdAt: curatorApplication.createdAt,
    })
    .from(curatorApplication)
    .innerJoin(user, eq(user.id, curatorApplication.userId))
    .innerJoin(city, eq(city.id, curatorApplication.cityId))
    .leftJoin(profile, eq(profile.userId, user.id))
    .where(eq(curatorApplication.status, "pending"))
    .orderBy(asc(curatorApplication.createdAt))
    .limit(limit);
  return rows.map(({ createdAt, ...row }) => ({ ...row, createdAt: createdAt.toISOString() }));
}

type Decision = "approved" | "declined";

/** Approving grants the city (`granted_via` application) and makes a plain account an editor. Repeating a decision returns it. */
export async function decideApplication(db: Database, admin: CurrentUser, id: string, decision: Decision): Promise<Result<CuratorApplication & { userId: string }, AppError>> {
  const decided = await inTransaction(db, async (tx): Promise<Result<void, AppError>> => {
    const [row] = await tx.select().from(curatorApplication).where(eq(curatorApplication.id, id)).for("update");
    if (!row) return err({ code: "not_found", message: "No such application" });
    if (row.status === decision) return ok(undefined);
    if (row.status !== "pending") return err({ code: "conflict", message: `This application was already ${row.status}` });
    if (decision === "approved") {
      await lockFor(tx, "curator", row.userId);
      await tx.insert(cityEditor).values({ cityId: row.cityId, userId: row.userId, grantedBy: admin.id, grantedVia: "application" }).onConflictDoNothing();
      await tx
        .update(user)
        .set({ role: "editor", updatedAt: new Date() })
        .where(and(eq(user.id, row.userId), eq(user.role, "user")));
    }
    await tx.update(curatorApplication).set({ status: decision, decidedBy: admin.id, decidedAt: new Date() }).where(eq(curatorApplication.id, id));
    return ok(undefined);
  });
  if (decided.isErr()) return err(decided.error);
  const saved = await loadApplication(db, id);
  return saved ? ok({ ...toApplication(saved), userId: saved.userId }) : err({ code: "internal_error", message: "The application could not be read back" });
}

/** SQL, beside `city_editor`: a grant by application to an editor who decided nothing as a curator for a while. */
const lapsing = and(
  eq(cityEditor.grantedVia, "application"),
  sql`${cityEditor.grantedAt} < ${days(lapseDays)}`,
  sql`exists (select 1 from ${user} where ${user.id} = ${cityEditor.userId} and ${user.role} = 'editor')`,
  sql`not exists (select 1 from ${reviewEvent} where ${decisionOnOthers(sql`${cityEditor.userId}`)}
    and ${reviewEvent.details} ->> 'as' = 'curator' and ${reviewEvent.createdAt} > ${days(lapseDays)})`,
);

/** Takes back cities granted by application from curators who decided nothing for a while; script grants and admins stay. */
export async function lapseCurators(db: Database): Promise<number> {
  const accounts = await db.selectDistinct({ userId: cityEditor.userId }).from(cityEditor).where(lapsing);
  let lapsed = 0;
  for (const { userId } of accounts) {
    try {
      lapsed += await lapseCurator(db, userId);
    } catch (error) {
      // One account's lock timeout mustn't keep the rest from lapsing; tomorrow's run retries it.
      logFailure("Curator lapse", error);
    }
  }
  return lapsed;
}

function lapseCurator(db: Database, userId: string): Promise<number> {
  return db.transaction(async (tx) => {
    // Grants and approvals take the same lock, so none lands between reading the grants and the demotion.
    await lockFor(tx, "curator", userId);
    const taken = await tx.delete(cityEditor).where(and(eq(cityEditor.userId, userId), lapsing)).returning({ cityId: cityEditor.cityId });
    if (taken.length > 0) {
      await tx
        .update(user)
        .set({ role: "user", updatedAt: new Date() })
        .where(and(eq(user.id, userId), eq(user.role, "editor"), sql`not exists (select 1 from ${cityEditor} where ${cityEditor.userId} = ${user.id})`));
    }
    return taken.length;
  });
}
