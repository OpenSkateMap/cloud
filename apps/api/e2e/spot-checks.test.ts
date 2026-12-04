import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Database, openDatabase, schema } from "@openskatemap/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { SpotCheckSchema, SpotDetailsSchema } from "../src/lib/spot-schemas.ts";
import { SubmissionSchema } from "../src/lib/submission-schemas.ts";
import { call, createRider, e2eUrl, read } from "./support.ts";

const { spot, spotCheck, submission, user } = schema;

type Rider = Awaited<ReturnType<typeof createRider>>;

describe.skipIf(!e2eUrl)("spot checks (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const tag = crypto.randomUUID().slice(0, 8);
  const spotIds: string[] = [];
  let db: Database;
  let rider: Rider, other: Rider;

  const check = (spotId: string, as: Rider, body: Record<string, unknown>) =>
    call(`/v1/spots/${spotId}/checks`, { method: "POST", headers: { ...as.bearer, "content-type": "application/json" }, body: JSON.stringify(body) });
  const checked = async (spotId: string, as: Rider, body: Record<string, unknown>) => {
    const answer = await check(spotId, as, body);
    expect(answer.status).toBe(200);
    return SpotCheckSchema.parse(answer.body.data);
  };
  const newSpot = async (fields: Partial<typeof spot.$inferInsert> = {}) => {
    const id = `e2e-spot-${tag}-${crypto.randomUUID().slice(0, 8)}`;
    spotIds.push(id);
    await db.insert(spot).values({ id, title: "Check Ledge", kind: "street", location: { latitude: 41.38, longitude: 2.14 }, ...fields });
    return id;
  };
  const versionOf = async (spotId: string) => (await db.select({ version: spot.version, condition: spot.condition }).from(spot).where(eq(spot.id, spotId)))[0]!;
  const details = async (spotId: string) => (await read(SpotDetailsSchema, `/v1/spots?ids=${spotId}`, { headers: rider.bearer })).spots[0]!;

  beforeAll(async () => {
    db = (await database!).db;
    [rider, other] = [await createRider(db, "Checker"), await createRider(db, "Other Checker")];
  });

  afterAll(async () => {
    await db.delete(submission).where(inArray(submission.spotId, spotIds));
    await db.delete(spot).where(inArray(spot.id, spotIds));
    await db.delete(user).where(inArray(user.id, [rider, other].map((who) => who.userId)));
    await (await database!).close();
  });

  test("a confirmation applies at once, never moves the spot's version, and a repeat that day replaces it", async () => {
    const spotId = await newSpot();
    const before = await versionOf(spotId);
    expect(await details(spotId)).toMatchObject({ lastCheckedAt: null, checksLast30Days: 0, myLastCheckedAt: null });

    const first = await checked(spotId, rider, { answer: "skateable", latitude: 41.3801, longitude: 2.1402, accuracy: 12 });
    expect(first).toMatchObject({ spotId, answer: "skateable", atSpot: true, counted: true, editId: null, editStatus: null });
    const resent = await checked(spotId, rider, { answer: "skateable", latitude: 41.3801, longitude: 2.1402, accuracy: 20 });
    expect([resent.id, resent.createdAt, resent.counted]).toEqual([first.id, first.createdAt, true]);
    const again = await checked(spotId, rider, { answer: "visited" });
    expect([again.id, again.answer, again.atSpot, again.counted]).toEqual([first.id, "visited", false, false]);
    expect(await db.$count(spotCheck, eq(spotCheck.spotId, spotId))).toBe(1);

    expect(await versionOf(spotId)).toEqual(before);
    const shown = await details(spotId);
    expect(shown.checksLast30Days).toBe(1);
    expect(shown.lastCheckedAt).toBe(again.createdAt);
    expect(shown.myLastCheckedAt).toBe(again.createdAt);
  });

  test("knobbed becomes the reporter's pending condition edit, once; the spot stays as it is until a curator decides", async () => {
    const spotId = await newSpot();
    const before = await versionOf(spotId);
    const report = await checked(spotId, rider, { answer: "knobbed" });
    expect([report.editId, report.editStatus]).toEqual([report.id, "pending"]);
    const [edit] = await db.select().from(submission).where(eq(submission.id, report.editId!));
    expect(edit).toMatchObject({ kind: "edit_spot", status: "pending", submittedBy: rider.userId, spotId, condition: "knobbed", changedFields: ["condition"] });
    expect(await versionOf(spotId)).toEqual(before);

    const history = await call("/v1/me/submissions", { headers: rider.bearer });
    const mine = (history.body.data as { submissions: unknown[] }).submissions.map((row) => SubmissionSchema.parse(row));
    expect(mine.find((row) => row.id === report.id)).toMatchObject({ kind: "edit_spot", condition: "knobbed" });

    const repeat = await checked(spotId, rider, { answer: "gone" });
    expect([repeat.id, repeat.editId]).toEqual([report.id, report.id]);
    expect((await db.select({ condition: submission.condition }).from(submission).where(eq(submission.id, report.id)))[0]?.condition).toBe("demolished");

    const second = await checked(spotId, other, { answer: "knobbed" });
    expect(second.editId).toBeNull();
    expect(await db.$count(submission, eq(submission.spotId, spotId))).toBe(1);
    expect(await details(spotId)).toMatchObject({ lastCheckedAt: null, checksLast30Days: 0, myLastCheckedAt: repeat.createdAt });
    const theirs = (await read(SpotDetailsSchema, `/v1/spots?ids=${spotId}`, { headers: other.bearer })).spots[0]!;
    expect(theirs.myLastCheckedAt).toBe(second.createdAt);
  });

  test("the server decides whether a check was made at the spot; only confirmations there are paid, five a day", async () => {
    const spotId = await newSpot();
    const far = await checked(spotId, other, { answer: "skateable", latitude: 41.39, longitude: 2.14, accuracy: 5 });
    expect([far.atSpot, far.counted]).toEqual([false, false]);
    const blurry = await checked(spotId, other, { answer: "skateable", latitude: 41.3801, longitude: 2.1402, accuracy: 150 });
    expect([blurry.atSpot, blurry.counted]).toEqual([false, false]);
    const unsure = await checked(spotId, other, { answer: "skateable", latitude: 41.3801, longitude: 2.1402 });
    expect([unsure.atSpot, unsure.counted]).toEqual([false, false]);
    const report = await checked(spotId, other, { answer: "knobbed", latitude: 41.3801, longitude: 2.1402, accuracy: 10 });
    expect([report.atSpot, report.counted]).toEqual([true, false]);

    for (let paid = 0; paid < 5; paid += 1) {
      const elsewhere = await newSpot();
      await db.insert(spotCheck).values({ spotId: elsewhere, userId: other.userId, answer: "visited", accuracy: 5, atSpot: true });
    }
    const sixth = await checked(await newSpot(), other, { answer: "visited", latitude: 41.38, longitude: 2.14, accuracy: 5 });
    expect([sixth.atSpot, sixth.counted]).toEqual([true, false]);
    const accuracyAlone = await check(spotId, other, { answer: "visited", accuracy: 5 });
    expect(accuracyAlone.status).toBe(422);
  });

  test("an admin's report applies at once, as their edits do", async () => {
    const admin = await createRider(db, "Check Admin");
    await db.update(user).set({ role: "admin" }).where(eq(user.id, admin.userId));
    try {
      const spotId = await newSpot();
      const report = await checked(spotId, admin, { answer: "gone" });
      expect([report.editId, report.editStatus]).toEqual([report.id, "approved"]);
      const [edit] = await db.select({ status: submission.status, reviewedBy: submission.reviewedBy }).from(submission).where(eq(submission.id, report.editId!));
      expect(edit).toEqual({ status: "approved", reviewedBy: admin.userId });
      expect((await versionOf(spotId)).condition).toBe("demolished");
    } finally {
      await db.delete(submission).where(eq(submission.submittedBy, admin.userId));
      await db.delete(user).where(eq(user.id, admin.userId));
    }
  });

  test("taking back a report the same day keeps the edit for curators", async () => {
    const spotId = await newSpot();
    const report = await checked(spotId, rider, { answer: "knobbed" });
    const corrected = await checked(spotId, rider, { answer: "skateable" });
    expect([corrected.id, corrected.editId]).toEqual([report.id, null]);
    expect((await db.select({ status: submission.status }).from(submission).where(eq(submission.id, report.editId!)))[0]?.status).toBe("pending");
  });

  test("reports sent at the same moment make one condition edit", async () => {
    const riders = [rider, other, await createRider(db, "Third Checker")];
    try {
      for (let round = 0; round < 3; round += 1) {
        const spotId = await newSpot();
        const answers = await Promise.all(riders.map((who) => check(spotId, who, { answer: "knobbed" })));
        expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
        expect(await db.$count(submission, eq(submission.spotId, spotId))).toBe(1);
      }
    } finally {
      await db.delete(user).where(eq(user.id, riders[2]!.userId));
    }
  });

  test("checks racing a rider's own condition edit never add a second report beside it", async () => {
    const editor = await createRider(db, "Condition Editor");
    const pendingConditionEdits = (spotId: string) =>
      db
        .select({ id: submission.id, submittedBy: submission.submittedBy })
        .from(submission)
        .where(and(eq(submission.spotId, spotId), eq(submission.status, "pending"), sql`'condition' = any(${submission.changedFields})`));
    const manualEdit = (spotId: string) =>
      call(`/v1/spot-edits/${crypto.randomUUID()}`, {
        method: "PUT",
        headers: { ...editor.bearer, "content-type": "application/json" },
        body: JSON.stringify({ spotId, changes: { condition: "knobbed" } }),
      });
    try {
      const settled = await newSpot();
      expect((await manualEdit(settled)).status).toBe(200);
      const late = await Promise.all([rider, other].map((who) => checked(settled, who, { answer: "knobbed" })));
      expect(late.map((report) => report.editId)).toEqual([null, null]);
      expect(await pendingConditionEdits(settled)).toHaveLength(1);

      for (let round = 0; round < 3; round += 1) {
        const spotId = await newSpot();
        const answers = await Promise.all([manualEdit(spotId), check(spotId, rider, { answer: "knobbed" }), check(spotId, other, { answer: "knobbed" })]);
        expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
        const waiting = await pendingConditionEdits(spotId);
        expect(waiting.filter((edit) => edit.submittedBy === editor.userId)).toHaveLength(1);
        expect(waiting.filter((edit) => edit.submittedBy !== editor.userId).length).toBeLessThanOrEqual(1);
      }
    } finally {
      await db.delete(submission).where(eq(submission.submittedBy, editor.userId));
      await db.delete(user).where(eq(user.id, editor.userId));
    }
  });

  test("at the spot means a fix of 100 m or better within 150 m of it", async () => {
    const at = async (latitude: number, accuracy: number) => (await checked(await newSpot(), other, { answer: "visited", latitude, longitude: 2.14, accuracy })).atSpot;
    expect(await at(41.38, 100)).toBe(true);
    expect(await at(41.38, 100.5)).toBe(false);
    // A thousandth of a degree of latitude is about 111 m here.
    expect(await at(41.38126, 10)).toBe(true);
    expect(await at(41.38144, 10)).toBe(false);
  });

  test("checks of a spot taken down for a rule no longer use up the day's paid checks", async () => {
    const payer = await createRider(db, "Payer");
    try {
      for (let paid = 0; paid < 5; paid += 1) {
        const takenDown = await newSpot({ status: "removed", removalReason: "duplicate", removedAt: new Date() });
        await db.insert(spotCheck).values({ spotId: takenDown, userId: payer.userId, answer: "visited", accuracy: 5, atSpot: true });
      }
      const sixth = await checked(await newSpot(), payer, { answer: "visited", latitude: 41.38, longitude: 2.14, accuracy: 5 });
      expect([sixth.atSpot, sixth.counted]).toEqual([true, true]);
    } finally {
      await db.delete(user).where(eq(user.id, payer.userId));
    }
  });

  test("a report the spot already says sends nothing", async () => {
    const spotId = await newSpot({ condition: "demolished" });
    expect((await checked(spotId, rider, { answer: "gone" })).editId).toBeNull();
    expect(await db.$count(submission, eq(submission.spotId, spotId))).toBe(0);
  });

  test("private, removed and unknown spots are 404; half a location is 422", async () => {
    const hidden = await newSpot({ visibility: "private", createdBy: rider.userId });
    const removed = await newSpot({ status: "removed" });
    for (const spotId of [hidden, removed, `e2e-spot-${tag}-nowhere`]) {
      expect((await check(spotId, rider, { answer: "skateable" })).status).toBe(404);
    }
    const open = await newSpot();
    const half = await check(open, rider, { answer: "visited", latitude: 41.38 });
    expect([half.status, half.body.error?.code]).toEqual([422, "validation_failed"]);
  });
});
