import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Database, openDatabase, schema } from "@openskatemap/db";
import { inArray, sql } from "drizzle-orm";
import { weekOfDate, weekStart } from "../src/lib/contribution-rules.ts";
import { ContributorStatsSchema, TimeZoneSchema } from "../src/lib/contributor-schemas.ts";
import { activityWeeks, earnedBy, typicalReviewHours } from "../src/services/stats.ts";
import { call, createRider, e2eUrl, read } from "./support.ts";

const { reviewEvent, spot, spotCheck, spotVideo, submission, user } = schema;

type Rider = Awaited<ReturnType<typeof createRider>>;
type SubmissionRow = typeof submission.$inferInsert;

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

describe.skipIf(!e2eUrl)("points, levels and streaks (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const tag = crypto.randomUUID().slice(0, 8);
  const spotIds: string[] = [];
  let db: Database;
  let rider: Rider, other: Rider, curator: Rider, weekly: Rider;

  const newSpot = async (fields: Partial<typeof spot.$inferInsert> = {}) => {
    const id = `e2e-spot-${tag}-${crypto.randomUUID().slice(0, 8)}`;
    spotIds.push(id);
    await db.insert(spot).values({ id, title: "Stats Rail", kind: "street", location: { latitude: -60, longitude: 10 }, ...fields });
    return id;
  };
  const approved = (by: Rider, spotId: string, fields: Partial<SubmissionRow> = {}) =>
    db.insert(submission).values({
      id: crypto.randomUUID(),
      kind: "new_spot",
      status: "approved",
      submittedBy: by.userId,
      title: "Stats Rail",
      spotKind: "street",
      location: { latitude: -60, longitude: 10 },
      spotId,
      reviewedBy: curator.userId,
      reviewedAt: new Date(),
      ...fields,
    });
  const edit = (by: Rider, spotId: string, changedFields: SubmissionRow["changedFields"], fields: Partial<SubmissionRow> = {}) =>
    approved(by, spotId, { kind: "edit_spot", changedFields, ...fields });
  const weeksOf = async (who: Rider, zone: string) => (await activityWeeks(db, who.userId, zone))._unsafeUnwrap().counted;
  const json = (method: string, as: Rider, body: unknown) => ({ method, headers: { ...as.bearer, "content-type": "application/json" }, body: JSON.stringify(body) });
  const video = (by: Rider, spotId: string, fields: Partial<typeof spotVideo.$inferInsert> = {}) => {
    const externalId = crypto.randomUUID().slice(0, 11);
    return db.insert(spotVideo).values({
      id: crypto.randomUUID(),
      spotId,
      provider: "youtube",
      externalId,
      url: `https://www.youtube.com/watch?v=${externalId}`,
      status: "approved",
      submittedBy: by.userId,
      reviewedBy: curator.userId,
      reviewedAt: new Date(),
      ...fields,
    });
  };

  beforeAll(async () => {
    db = (await database!).db;
    [rider, other, curator, weekly] = [await createRider(db, "Points"), await createRider(db, "Other"), await createRider(db, "Stats Curator"), await createRider(db, "Weekly")];
  });

  afterAll(async () => {
    const people = [rider, other, curator, weekly].map((who) => who.userId);
    await db.delete(submission).where(inArray(submission.submittedBy, people));
    await db.delete(spot).where(inArray(spot.id, spotIds));
    await db.delete(user).where(inArray(user.id, people));
    await (await database!).close();
  });

  test("points come with approval, capped per spot, taken back only for a takedown over a rule", async () => {
    const first = await newSpot();
    await approved(rider, first, { approvedPhotoCount: 4, firstPhotos: true });
    await edit(rider, first, ["photos"], { approvedPhotoCount: 2 });

    const others = await newSpot({ createdBy: other.userId });
    await edit(rider, others, ["title"], { createdAt: daysAgo(10) });
    await edit(rider, others, ["description", "photos"], { createdAt: daysAgo(9) });
    await edit(rider, others, ["condition"], { createdAt: daysAgo(1) });
    for (let clip = 0; clip < 3; clip += 1) await video(rider, others);

    const duplicate = await newSpot({ status: "removed", removalReason: "duplicate", removedAt: new Date() });
    await approved(rider, duplicate, { approvedPhotoCount: 1, firstPhotos: true });
    const gone = await newSpot({ status: "removed", removalReason: "unsafe_or_gone", removedAt: new Date() });
    await approved(rider, gone);

    const bare = await newSpot();
    await edit(other, bare, ["photos"], { approvedPhotoCount: 1, firstPhotos: true, reviewedAt: daysAgo(5) });
    await edit(rider, bare, ["photos"], { approvedPhotoCount: 1, firstPhotos: true, reviewedAt: daysAgo(1) });

    await approved(rider, await newSpot(), { status: "pending", reviewedBy: null, reviewedAt: null, spotId: null });
    await db.insert(spotCheck).values([
      { spotId: others, userId: rider.userId, answer: "skateable", accuracy: 5, atSpot: true, day: "2026-11-16", createdAt: new Date("2026-11-16T10:00:00Z") },
      { spotId: others, userId: rider.userId, answer: "visited", accuracy: 5, atSpot: true, day: "2026-11-18", createdAt: new Date("2026-11-18T10:00:00Z") },
      { spotId: first, userId: rider.userId, answer: "visited" },
    ]);

    expect(await earnedBy(db, rider.userId)).toEqual({ newSpots: 2, photos: 4, firstPhotoSpots: 1, videos: 2, factEdits: 2, checks: 1 });
    expect(await earnedBy(db, other.userId)).toMatchObject({ photos: 1, firstPhotoSpots: 1 });
    const stats = await read(ContributorStatsSchema, "/v1/me/stats", { headers: rider.bearer });
    // 2 spots, 4 photos, one first-photos bonus, 2 videos, 2 fact edits, 1 check.
    expect(stats).toMatchObject({ points: 50 + 20 + 10 + 20 + 10 + 2, level: 2, levelPoints: 50, nextLevelPoints: 150 });
  });

  test("a curator's decisions earn nothing but keep their week", async () => {
    const spotId = await newSpot();
    const decided = crypto.randomUUID();
    await approved(other, spotId, { id: decided, reviewedBy: weekly.userId });
    await db.insert(reviewEvent).values({ submissionId: decided, actorId: weekly.userId, action: "approve", createdAt: new Date("2026-10-07T12:00:00Z") });
    const own = crypto.randomUUID();
    await approved(weekly, spotId, { id: own, reviewedBy: weekly.userId, createdAt: new Date("2026-10-14T12:00:00Z") });
    await db.insert(reviewEvent).values({ submissionId: own, actorId: weekly.userId, action: "approve", createdAt: new Date("2026-10-21T12:00:00Z") });

    expect(await earnedBy(db, weekly.userId)).toMatchObject({ newSpots: 0 });
    const counted = await weeksOf(weekly, "UTC");
    expect(counted).toContain(weekOfDate("2026-10-05"));
    expect(counted).toContain(weekOfDate("2026-10-12"));
    expect(counted).not.toContain(weekOfDate("2026-10-19"));
  });

  test("a week locks at send, voided only by a spam rejection; checks count only at the spot; weeks follow the time zone", async () => {
    const spotId = await newSpot();
    const sunday = new Date("2026-11-22T23:30:00Z");
    await approved(weekly, spotId, { status: "pending", reviewedBy: null, reviewedAt: null, spotId: null, createdAt: sunday });
    await approved(weekly, spotId, { status: "rejected", rejectReason: "duplicate", spotId: null, createdAt: new Date("2026-11-04T12:00:00Z") });
    await approved(weekly, spotId, { status: "rejected", rejectReason: "not_a_spot", spotId: null, createdAt: new Date("2026-10-28T12:00:00Z") });
    await db.insert(spotCheck).values([
      { spotId, userId: weekly.userId, answer: "visited", day: "2026-09-02", createdAt: new Date("2026-09-02T12:00:00Z") },
      { spotId, userId: weekly.userId, answer: "knobbed", accuracy: 8, atSpot: true, day: "2026-09-09", createdAt: new Date("2026-09-09T12:00:00Z") },
    ]);

    await video(weekly, spotId, { status: "rejected", rejectReason: "not_skating", createdAt: new Date("2026-08-12T12:00:00Z") });
    await video(weekly, spotId, { status: "rejected", rejectReason: "duplicate", createdAt: new Date("2026-08-19T12:00:00Z") });

    const utc = await weeksOf(weekly, "UTC");
    expect(utc).toContain(weekOfDate("2026-11-16"));
    expect(utc).not.toContain(weekOfDate("2026-11-23"));
    expect(utc).toContain(weekOfDate("2026-11-02"));
    expect(utc).not.toContain(weekOfDate("2026-10-26"));
    expect(utc).toContain(weekOfDate("2026-09-07"));
    expect(utc).not.toContain(weekOfDate("2026-08-31"));
    expect(utc).not.toContain(weekOfDate("2026-08-10"));
    expect(utc).toContain(weekOfDate("2026-08-17"));

    const tokyo = await weeksOf(weekly, "Asia/Tokyo");
    expect(tokyo).toContain(weekOfDate("2026-11-23"));
    expect(tokyo).not.toContain(weekOfDate("2026-11-16"));
  });

  test("the time zone must be an IANA name; the answer has every number", async () => {
    for (const zone of ["Mars%2FBase", "%2B05%3A30", "UTC%2B5"]) {
      const answer = await call(`/v1/me/stats?timeZone=${zone}`, { headers: weekly.bearer });
      expect([answer.status, answer.body.error?.code]).toEqual([422, "validation_failed"]);
    }
    const stats = await read(ContributorStatsSchema, "/v1/me/stats?timeZone=America%2FLos_Angeles", { headers: weekly.bearer });
    expect(stats.totalWeeks).toBeGreaterThanOrEqual(4);
    expect(stats.bestStreakWeeks).toBeGreaterThanOrEqual(1);
    expect(stats.checksSent).toBe(2);
  });

  test("a Sunday evening send in Los Angeles counts for that week, though it's Monday in UTC", async () => {
    const angeleno = await createRider(db, "Angeleno");
    try {
      await approved(angeleno, await newSpot(), { status: "pending", reviewedBy: null, reviewedAt: null, spotId: null, createdAt: new Date("2026-11-30T05:00:00Z") });
      const weeks = await weeksOf(angeleno, "America/Los_Angeles");
      expect(weeks).toEqual([weekOfDate("2026-11-23")]);
      expect(await weeksOf(angeleno, "UTC")).toEqual([weekOfDate("2026-11-30")]);
    } finally {
      await db.delete(submission).where(inArray(submission.submittedBy, [angeleno.userId]));
      await db.delete(user).where(inArray(user.id, [angeleno.userId]));
    }
  });

  test("a send now counts this week at both ends of the clock", async () => {
    const traveller = await createRider(db, "Traveller");
    try {
      await approved(traveller, await newSpot(), { status: "pending", reviewedBy: null, reviewedAt: null, spotId: null });
      for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
        const stats = await read(ContributorStatsSchema, `/v1/me/stats?timeZone=${encodeURIComponent(zone)}`, { headers: traveller.bearer });
        expect(stats).toMatchObject({ thisWeekCounted: true, streakWeeks: 1 });
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
        expect(stats.weeks?.at(-1)).toEqual({ start: weekStart(weekOfDate(today)), state: "counted" });
        expect(stats.weeks?.slice(0, -1).every((week) => week.state === "missed")).toBe(true);
      }
    } finally {
      await db.delete(submission).where(inArray(submission.submittedBy, [traveller.userId]));
      await db.delete(user).where(inArray(user.id, [traveller.userId]));
    }
  });

  test("the last eight weeks say counted, rest, missed or open, as the streak counts them", async () => {
    const regular = await createRider(db, "Regular");
    try {
      for (const weeksAgo of [7, 6, 5, 4, 2]) {
        await approved(regular, await newSpot(), { status: "pending", reviewedBy: null, reviewedAt: null, spotId: null, createdAt: daysAgo(7 * weeksAgo) });
      }
      const stats = await read(ContributorStatsSchema, "/v1/me/stats", { headers: regular.bearer });
      expect(stats.weeks?.map((week) => week.state)).toEqual(["counted", "counted", "counted", "counted", "rest", "counted", "missed", "open"]);
      expect(stats).toMatchObject({ streakWeeks: 0, restWeeks: 0, bestStreakWeeks: 5, thisWeekCounted: false });
    } finally {
      await db.delete(submission).where(inArray(submission.submittedBy, [regular.userId]));
      await db.delete(user).where(inArray(user.id, [regular.userId]));
    }
  });

  test("a zone Postgres doesn't know is a 422, not a crash", async () => {
    expect(TimeZoneSchema.safeParse("US/Pacific-New").success).toBe(true);
    const answer = await call("/v1/me/stats?timeZone=US%2FPacific-New", { headers: weekly.bearer });
    expect([answer.status, answer.body.error?.code]).toEqual([422, "validation_failed"]);
  });

  test("approving your own spot, photos or video earns nothing", async () => {
    const own = await createRider(db, "Self Approver");
    try {
      const spotId = await newSpot();
      await approved(own, spotId, { reviewedBy: own.userId, approvedPhotoCount: 2, firstPhotos: true });
      await video(own, spotId, { reviewedBy: own.userId });
      expect(await earnedBy(db, own.userId)).toEqual({ newSpots: 0, photos: 0, firstPhotoSpots: 0, videos: 0, factEdits: 0, checks: 0 });
    } finally {
      await db.delete(submission).where(inArray(submission.submittedBy, [own.userId]));
      await db.delete(user).where(inArray(user.id, [own.userId]));
    }
  });

  test("a private spot keeps no week", async () => {
    const keeper = await createRider(db, "Private Keeper");
    try {
      const collectionId = crypto.randomUUID();
      expect((await call(`/v1/collections/${collectionId}`, json("PUT", keeper, { name: "Mine" }))).status).toBe(200);
      const body = { kind: "new_spot", title: "Garage Box", spotKind: "diy", latitude: -60, longitude: 10.5, collectionId, photos: [] };
      const saved = await call(`/v1/submissions/${crypto.randomUUID()}`, json("PUT", keeper, body));
      expect([saved.status, saved.body.data?.status]).toEqual([200, "approved"]);
      expect(await read(ContributorStatsSchema, "/v1/me/stats", { headers: keeper.bearer })).toMatchObject({ totalWeeks: 0, thisWeekCounted: false });
    } finally {
      await db.delete(submission).where(inArray(submission.submittedBy, [keeper.userId]));
      await db.delete(spot).where(sql`${spot.createdBy} = ${keeper.userId}`);
      await db.delete(user).where(inArray(user.id, [keeper.userId]));
    }
  });

  test("the typical review time is the median of others' decisions over 90 days, null under five", async () => {
    const rolledBack = new Error("rolled back");
    const medians: (number | null)[] = [];
    const now = Date.now();
    const work = db.transaction(async (tx) => {
      const window = sql`now() - interval '91 days'`;
      await tx.update(submission).set({ reviewedAt: sql`${submission.reviewedAt} - interval '1000 days'` }).where(sql`${submission.reviewedAt} > ${window}`);
      await tx.update(spotVideo).set({ reviewedAt: sql`${spotVideo.reviewedAt} - interval '1000 days'` }).where(sql`${spotVideo.reviewedAt} > ${window}`);
      const decided = (hours: number, reviewedBy = curator.userId) =>
        tx.insert(submission).values({
          id: crypto.randomUUID(),
          kind: "new_spot",
          status: "rejected",
          rejectReason: "duplicate",
          submittedBy: other.userId,
          title: "Timed",
          spotKind: "street",
          location: { latitude: -60, longitude: 10 },
          reviewedBy,
          createdAt: new Date(now - hours * 3_600_000),
          reviewedAt: new Date(now),
        });
      for (const hours of [1, 2, 3, 4]) await decided(hours);
      medians.push(await typicalReviewHours(tx));
      await decided(100);
      medians.push(await typicalReviewHours(tx));
      for (let self = 0; self < 5; self += 1) await decided(0, other.userId);
      medians.push(await typicalReviewHours(tx));
      throw rolledBack;
    });
    await expect(work).rejects.toThrow("rolled back");
    expect(medians).toEqual([null, 3, 3]);
  });
});
