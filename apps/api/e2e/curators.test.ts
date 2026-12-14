import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Database, openDatabase, schema } from "@openskatemap/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { CuratorApplicationCardSchema, CuratorApplicationSchema } from "../src/lib/contributor-schemas.ts";
import { MeSchema } from "../src/lib/me.ts";
import { lapseCurators } from "../src/services/curators.ts";
import { call, createRider, e2eUrl, pushRecorder, read } from "./support.ts";
import { z } from "@hono/zod-openapi";

const { city, cityEditor, curatorApplication, profile, reviewEvent, spot, spotVideo, submission, user } = schema;

type Rider = Awaited<ReturnType<typeof createRider>>;

const DAY = 86_400_000;

describe.skipIf(!e2eUrl)("city curator invitations and applications (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const tag = crypto.randomUUID().slice(0, 8);
  const lisbon = { id: `e2e-city-${tag}-lis`, slug: `e2e-${tag}-lis`, name: `E2E Lisbon ${tag}`, longitude: 30.5 };
  const porto = { id: `e2e-city-${tag}-opo`, slug: `e2e-${tag}-opo`, name: `E2E Porto ${tag}`, longitude: 40.5 };
  const riders: Rider[] = [];
  let db: Database;
  let admin: Rider, editor: Rider, plain: Rider;

  const rider = async (name: string) => {
    const made = await createRider(db, name);
    riders.push(made);
    return made;
  };
  const json = (method: string, as: Rider, body: unknown = {}) => ({ method, headers: { ...as.bearer, "content-type": "application/json" }, body: JSON.stringify(body) });
  const addSpots = async (by: Rider, place: { longitude: number }, howMany: number, fields: Partial<typeof submission.$inferInsert> = {}) => {
    const ids: string[] = [];
    for (let n = 0; n < howMany; n += 1) {
      const spotId = `e2e-spot-${tag}-${crypto.randomUUID().slice(0, 8)}`;
      const location = { latitude: -49.5, longitude: place.longitude };
      await db.insert(spot).values({ id: spotId, title: "Curator Ledge", kind: "street", location, createdBy: by.userId });
      const id = crypto.randomUUID();
      await db.insert(submission).values({
        id,
        kind: "new_spot",
        status: "approved",
        submittedBy: by.userId,
        title: "Curator Ledge",
        spotKind: "street",
        location,
        spotId,
        reviewedBy: admin.userId,
        reviewedAt: new Date(),
        ...fields,
      });
      ids.push(id);
    }
    return ids;
  };
  const me = (as: Rider) => read(MeSchema, "/v1/me", { headers: as.bearer });
  const seen = async (id: string) => (await db.select({ updatedAt: submission.updatedAt }).from(submission).where(eq(submission.id, id)))[0]!.updatedAt.toISOString();
  const pendingVideo = async (by: Rider, spotId: string) => {
    const id = crypto.randomUUID();
    const externalId = crypto.randomUUID().slice(0, 11);
    await db.insert(spotVideo).values({ id, spotId, provider: "youtube", externalId, url: `https://www.youtube.com/watch?v=${externalId}`, submittedBy: by.userId });
    const [row] = await db.select({ updatedAt: spotVideo.updatedAt }).from(spotVideo).where(eq(spotVideo.id, id));
    return { id, seenUpdatedAt: row!.updatedAt.toISOString() };
  };
  const spotOf = async (submissionId: string) => (await db.select({ spotId: submission.spotId }).from(submission).where(eq(submission.id, submissionId)))[0]!.spotId!;
  const apply = (as: Rider, cityId: string, note?: string) => call("/v1/me/curator-applications", json("POST", as, { cityId, note }));

  beforeAll(async () => {
    db = (await database!).db;
    [admin, editor, plain] = [await rider("Curator Admin"), await rider("Curator Editor"), await rider("Curator Plain")];
    await db.update(user).set({ role: "admin" }).where(eq(user.id, admin.userId));
    await db.insert(city).values(
      [lisbon, porto].map(({ longitude, ...place }) => ({
        ...place,
        countryCode: "PT",
        area: sql`ST_Multi(ST_MakeEnvelope(${longitude - 0.5}, -50, ${longitude + 0.5}, -49, 4326))`,
      })),
    );
    await db.update(user).set({ role: "editor" }).where(eq(user.id, editor.userId));
    await db.insert(cityEditor).values({ cityId: porto.id, userId: editor.userId });
  });

  afterAll(async () => {
    const people = riders.map((who) => who.userId);
    await db.delete(submission).where(inArray(submission.submittedBy, people));
    await db.delete(spot).where(inArray(spot.createdBy, people));
    await db.delete(city).where(inArray(city.id, [lisbon.id, porto.id]));
    await db.delete(user).where(inArray(user.id, people));
    await (await database!).close();
  });

  test("progress shows from five spots on the map; ten make an invitation; edits and taken-down spots don't count", async () => {
    const local = await rider("Local");
    await addSpots(local, lisbon, 4);
    expect(await me(local)).toMatchObject({ curatorInvite: null, curatorProgress: null });

    await addSpots(local, lisbon, 1);
    await addSpots(local, lisbon, 3, { kind: "edit_spot", changedFields: ["title"] });
    expect((await me(local)).curatorProgress).toEqual({ cityId: lisbon.id, cityName: lisbon.name, spotsOnMap: 5, needed: 10 });

    const [tenth] = await addSpots(local, lisbon, 5);
    expect(await me(local)).toMatchObject({ curatorInvite: { cityId: lisbon.id, cityName: lisbon.name, spotsOnMap: 10 }, curatorProgress: null });

    const [taken] = await db.select({ spotId: submission.spotId }).from(submission).where(eq(submission.id, tenth!));
    await db.update(spot).set({ status: "removed", removalReason: "duplicate", removedAt: new Date() }).where(eq(spot.id, taken!.spotId!));
    expect(await me(local)).toMatchObject({ curatorInvite: null, curatorProgress: { spotsOnMap: 9 } });
  });

  test("a curator's rejection in the last 30 days (not a spot owner's), being its curator already, or being an admin rules the invitation out", async () => {
    const busy = await rider("Busy");
    await addSpots(busy, lisbon, 10);
    const [rejected] = await addSpots(busy, porto, 1, { status: "rejected", rejectReason: "duplicate", spotId: null, reviewedAt: new Date(Date.now() - 29 * DAY) });
    expect((await me(busy)).curatorInvite).toBeNull();
    await db.update(submission).set({ reviewedAt: new Date(Date.now() - 31 * DAY) }).where(eq(submission.id, rejected!));
    expect((await me(busy)).curatorInvite).toMatchObject({ cityId: lisbon.id });

    const owner = await rider("Spot Owner");
    const [ownersSpot] = await addSpots(owner, porto, 1);
    const spotId = await spotOf(ownersSpot!);
    const turnedDown = crypto.randomUUID();
    expect((await call(`/v1/spot-edits/${turnedDown}`, json("PUT", busy, { spotId, changes: { title: "Not Curator Ledge" } }))).status).toBe(200);
    const ownerSaidNo = await call(`/v1/review/${turnedDown}/reject`, json("POST", owner, { reason: "duplicate", seenUpdatedAt: await seen(turnedDown) }));
    expect(ownerSaidNo.status).toBe(200);
    expect((await me(busy)).curatorInvite).toMatchObject({ cityId: lisbon.id });

    await db.insert(cityEditor).values({ cityId: lisbon.id, userId: busy.userId });
    expect(await me(busy)).toMatchObject({ curatorInvite: null, curatorProgress: null });

    await addSpots(admin, lisbon, 10);
    expect(await me(admin)).toMatchObject({ curatorInvite: null, curatorProgress: null });
  });

  test("a video a curator rejected rules the invitation out too; one the spot's owner turned down doesn't", async () => {
    const filmer = await rider("Filmer");
    const [first] = await addSpots(filmer, lisbon, 10);
    const owner = await rider("Video Spot Owner");
    const ownersSpot = await spotOf((await addSpots(owner, porto, 1))[0]!);

    const toOwner = await pendingVideo(filmer, ownersSpot);
    const byOwner = await call(`/v1/review/videos/${toOwner.id}/reject`, json("POST", owner, { reason: "duplicate", seenUpdatedAt: toOwner.seenUpdatedAt }));
    expect(byOwner.status).toBe(200);
    expect((await me(filmer)).curatorInvite).toMatchObject({ cityId: lisbon.id });

    const toCurator = await pendingVideo(filmer, await spotOf(first!));
    const byCurator = await call(`/v1/review/videos/${toCurator.id}/reject`, json("POST", admin, { reason: "not_skating", seenUpdatedAt: toCurator.seenUpdatedAt }));
    expect(byCurator.status).toBe(200);
    expect((await me(filmer)).curatorInvite).toBeNull();
  });

  test("private spots never count toward curating a city", async () => {
    const keeper = await rider("Keeper");
    const collectionId = crypto.randomUUID();
    expect((await call(`/v1/collections/${collectionId}`, json("PUT", keeper, { name: "Secret ledges" }))).status).toBe(200);
    for (let n = 0; n < 10; n += 1) {
      const body = { kind: "new_spot", title: "Secret Ledge", spotKind: "street", latitude: -49.5, longitude: lisbon.longitude + n / 1000, collectionId, photos: [] };
      const saved = await call(`/v1/submissions/${crypto.randomUUID()}`, json("PUT", keeper, body));
      expect([saved.status, saved.body.data?.status]).toEqual([200, "approved"]);
    }
    expect(await me(keeper)).toMatchObject({ curatorInvite: null, curatorProgress: null });
  });

  test("the invitation names the city with the most spots; applying is open only there, once", async () => {
    const both = await rider("Both Cities");
    await addSpots(both, porto, 10);
    await addSpots(both, lisbon, 11);
    expect((await me(both)).curatorInvite).toEqual({ cityId: lisbon.id, cityName: lisbon.name, spotsOnMap: 11 });

    const elsewhere = await apply(both, `e2e-city-${tag}-none`);
    expect([elsewhere.status, elsewhere.body.error?.code]).toEqual([409, "conflict"]);
    const applied = await apply(both, lisbon.id, "  I skate there every week  ");
    expect(applied.status).toBe(200);
    expect(CuratorApplicationSchema.parse(applied.body.data)).toMatchObject({ cityId: lisbon.id, cityName: lisbon.name, status: "pending", note: "I skate there every week", decidedAt: null });
    expect((await apply(both, lisbon.id)).status).toBe(409);
    expect((await me(both)).curatorInvite).toEqual({ cityId: porto.id, cityName: porto.name, spotsOnMap: 10 });
  });

  test("only admins list and decide applications", async () => {
    const applicant = await rider("Applicant");
    await addSpots(applicant, lisbon, 10);
    const { id } = CuratorApplicationSchema.parse((await apply(applicant, lisbon.id)).body.data);
    for (const as of [plain, editor, applicant]) {
      expect((await call("/v1/review/curator-applications", { headers: as.bearer })).status).toBe(403);
      expect((await call(`/v1/review/curator-applications/${id}/approve`, json("POST", as))).status).toBe(403);
      expect((await call(`/v1/review/curator-applications/${id}/decline`, json("POST", as))).status).toBe(403);
    }
  });

  test("approving grants the city by application, makes a plain account an editor and tells them; repeats return it", async () => {
    const applicant = await rider("Approved Applicant");
    await db.insert(profile).values({ userId: applicant.userId, username: `appl_${tag}` });
    await addSpots(applicant, lisbon, 10);
    await addSpots(applicant, porto, 1, { status: "rejected", rejectReason: "duplicate", spotId: null, reviewedAt: new Date(Date.now() - 60 * DAY) });
    const { id } = CuratorApplicationSchema.parse((await apply(applicant, lisbon.id, "Local")).body.data);

    const list = await read(z.object({ applications: z.array(CuratorApplicationCardSchema) }), "/v1/review/curator-applications", { headers: admin.bearer });
    expect(list.applications.find((card) => card.id === id)).toMatchObject({
      applicant: { id: applicant.userId, name: "Approved Applicant", username: `appl_${tag}` },
      city: { id: lisbon.id, name: lisbon.name },
      spotsOnMap: 10,
      rejectsLast90Days: 1,
      note: "Local",
    });

    const pushes = pushRecorder();
    const approved = await pushes.call(`/v1/review/curator-applications/${id}/approve`, json("POST", admin));
    expect(approved.status).toBe(200);
    expect(pushes.sent).toEqual([
      {
        idempotencyKey: `curator-approved-${id}`,
        to: [applicant.userId],
        topic: "review-results",
        title: `You're a ${lisbon.name} curator`,
        body: `New ${lisbon.name} spots and photos come to you to check.`,
        action: { name: "open_review_queue" },
      },
    ]);
    expect(CuratorApplicationSchema.parse(approved.body.data)).toMatchObject({ status: "approved" });
    expect(await db.select({ via: cityEditor.grantedVia, by: cityEditor.grantedBy }).from(cityEditor).where(eq(cityEditor.userId, applicant.userId))).toEqual([
      { via: "application", by: admin.userId },
    ]);
    expect((await me(applicant)).role).toBe("editor");

    expect((await call(`/v1/review/curator-applications/${id}/approve`, json("POST", admin))).status).toBe(200);
    expect((await call(`/v1/review/curator-applications/${id}/decline`, json("POST", admin))).status).toBe(409);
  });

  test("a declined applicant may apply for the city again after 90 days", async () => {
    const applicant = await rider("Declined Applicant");
    await addSpots(applicant, lisbon, 10);
    const { id } = CuratorApplicationSchema.parse((await apply(applicant, lisbon.id)).body.data);
    const declined = await call(`/v1/review/curator-applications/${id}/decline`, json("POST", admin));
    expect(CuratorApplicationSchema.parse(declined.body.data).status).toBe("declined");
    expect((await call(`/v1/review/curator-applications/${id}/approve`, json("POST", admin))).status).toBe(409);
    expect((await me(applicant)).curatorInvite).toBeNull();
    expect((await apply(applicant, lisbon.id)).status).toBe(409);

    await db.update(curatorApplication).set({ decidedAt: new Date(Date.now() - 91 * DAY) }).where(eq(curatorApplication.id, id));
    expect((await me(applicant)).curatorInvite).toMatchObject({ cityId: lisbon.id });
  });

  test("the approval that brings someone's spots in a city to ten invites them, once", async () => {
    const climber = await rider("Climber");
    await addSpots(climber, porto, 9);
    const pushes = pushRecorder();
    for (const longitude of [porto.longitude, porto.longitude + 0.01]) {
      const id = crypto.randomUUID();
      await db.insert(submission).values({
        id,
        kind: "new_spot",
        status: "pending",
        submittedBy: climber.userId,
        title: "Harbour Ledge",
        spotKind: "street",
        location: { latitude: -49.5, longitude },
      });
      const approved = await pushes.call(`/v1/review/${id}/approve`, json("POST", admin, { seenUpdatedAt: await seen(id) }));
      expect(approved.status).toBe(200);
      expect(pushes.sent.filter((push) => push.idempotencyKey?.startsWith("curator-invite-"))).toEqual([
        {
          idempotencyKey: `curator-invite-${climber.userId}-${porto.id}`,
          to: [climber.userId],
          topic: "review-results",
          title: `You've put 10 ${porto.name} spots on the map`,
          body: "Want to help check what comes in?",
          action: { name: "open_contribute" },
        },
      ]);
    }
  });

  test("application grants lapse after 90 days without a curator's decision; script grants, admins and active curators stay", async () => {
    const [quiet, active, scripted, ownerOnly] = [await rider("Quiet Curator"), await rider("Active Curator"), await rider("Script Curator"), await rider("Owner-only Curator")];
    const old = new Date(Date.now() - 91 * DAY);
    await db.update(user).set({ role: "editor" }).where(inArray(user.id, [quiet, active, scripted, ownerOnly].map((who) => who.userId)));
    await db.insert(cityEditor).values([
      { cityId: lisbon.id, userId: quiet.userId, grantedVia: "application", grantedAt: old },
      { cityId: lisbon.id, userId: active.userId, grantedVia: "application", grantedAt: old },
      { cityId: lisbon.id, userId: scripted.userId, grantedAt: old },
      { cityId: lisbon.id, userId: ownerOnly.userId, grantedVia: "application", grantedAt: old },
      { cityId: porto.id, userId: admin.userId, grantedVia: "application", grantedAt: old },
    ]);
    const [someone, another] = await addSpots(plain, lisbon, 2);
    const recently = new Date(Date.now() - 10 * DAY);
    await db.insert(reviewEvent).values([
      { submissionId: someone!, actorId: active.userId, action: "approve", details: { as: "curator" }, createdAt: recently },
      { submissionId: another!, actorId: ownerOnly.userId, action: "reject", details: { reason: "duplicate", as: "owner" }, createdAt: recently },
    ]);

    expect(await lapseCurators(db)).toBeGreaterThanOrEqual(2);
    const left = await db.select({ userId: cityEditor.userId }).from(cityEditor).where(inArray(cityEditor.userId, [quiet, active, scripted, ownerOnly, admin].map((who) => who.userId)));
    expect(left.map((row) => row.userId).sort()).toEqual([active.userId, scripted.userId, admin.userId].sort());
    const roles = await db.select({ id: user.id, role: user.role }).from(user).where(inArray(user.id, [quiet.userId, ownerOnly.userId]));
    expect(roles.map((row) => row.role)).toEqual(["user", "user"]);
    expect((await db.select({ role: user.role }).from(user).where(and(eq(user.id, admin.userId))))[0]?.role).toBe("admin");
  });
});
