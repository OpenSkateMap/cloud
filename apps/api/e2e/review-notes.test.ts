import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Database, openDatabase, schema } from "@openskatemap/db";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { SubmissionSchema } from "../src/lib/submission-schemas.ts";
import { MyVideoSchema, VideoSubmissionSchema } from "../src/lib/video-schemas.ts";
import { reviewResultNotice, videoResultNotice } from "../src/services/notifications.ts";
import { call, createRider, e2eUrl, pushRecorder } from "./support.ts";

const { city, cityEditor, photoUpload, spot, spotPhoto, spotVideo, submission, user } = schema;

const segment = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const jpeg = new Uint8Array([0xff, 0xd8, ...segment(0xc0, [8, 0x01, 0xe0, 0x02, 0x80, 1, 1, 0x11, 0]), 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0xff, 0xd9]);
const thumbhash = "1QcSHQRnh493V4dIh4eXh1h4kJUI";

type Rider = Awaited<ReturnType<typeof createRider>>;

describe.skipIf(!e2eUrl)("curator notes and what a contribution did (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const tag = crypto.randomUUID().slice(0, 8);
  const home = { id: `e2e-city-${tag}-notes`, slug: `e2e-${tag}-notes` };
  const made = { spots: [] as string[], uploads: [] as string[], submissions: [] as string[] };
  let db: Database;
  let rider: Rider, curator: Rider, owner: Rider;

  const json = (method: string, as: Rider, body: unknown) => ({ method, headers: { ...as.bearer, "content-type": "application/json" }, body: JSON.stringify(body) });
  const newId = () => {
    const id = crypto.randomUUID();
    made.submissions.push(id);
    return id;
  };
  const uploadPhoto = async () => {
    const id = crypto.randomUUID();
    made.uploads.push(id);
    await call(`/v1/photos/${id}`, { method: "PUT", headers: { ...rider.bearer, "content-type": "image/jpeg" }, body: jpeg });
    return id;
  };
  const keyOf = async (photoId: string) => (await db.select({ key: photoUpload.r2Key }).from(photoUpload).where(eq(photoUpload.id, photoId)))[0]!.key;
  const upload = (id: string) => ({ photoId: id, thumbhash, credit: { takenBy: "submitter" } });
  const seen = async (id: string) => (await db.select({ updatedAt: submission.updatedAt }).from(submission).where(eq(submission.id, id)))[0]!.updatedAt.toISOString();
  const approveRequest = async (id: string, body: Record<string, unknown> = {}, as = curator) =>
    json("POST", as, { seenUpdatedAt: await seen(id), wholePhotoList: true, ...body });
  const approve = async (id: string, body: Record<string, unknown> = {}) => call(`/v1/review/${id}/approve`, await approveRequest(id, body));
  const approvedPhotoCount = async (id: string) =>
    (await db.select({ count: submission.approvedPhotoCount }).from(submission).where(eq(submission.id, id)))[0]!.count;
  const fromHistory = async (id: string) => {
    const history = await call("/v1/me/submissions", { headers: rider.bearer });
    return (history.body.data as { submissions: unknown[] }).submissions.map((row) => SubmissionSchema.parse(row)).find((row) => row.id === id)!;
  };
  const submitSpot = async (photos: string[]) => {
    const id = newId();
    const body = { kind: "new_spot", title: "Notes Ledge", spotKind: "street", latitude: 51.5066, longitude: -0.1169, photos: photos.map(upload) };
    expect((await call(`/v1/submissions/${id}`, json("PUT", rider, body))).status).toBe(200);
    return id;
  };
  const bareSpot = async (photoCount = 0, createdBy: string | null = null) => {
    const spotId = `e2e-spot-${tag}-${crypto.randomUUID().slice(0, 8)}`;
    made.spots.push(spotId);
    await db.insert(spot).values({ id: spotId, title: "Bare Bank", kind: "street", location: { latitude: 51.505, longitude: -0.115 }, createdBy });
    for (let position = 0; position < photoCount; position += 1) {
      await db.insert(spotPhoto).values({ id: crypto.randomUUID(), spotId, r2Key: `photos/e2e-${tag}-${crypto.randomUUID()}.jpg`, width: 640, height: 480, thumbhash, hasPermission: true, position });
    }
    return spotId;
  };
  const spotPhotoIds = async (spotId: string) =>
    (await db.select({ id: spotPhoto.id }).from(spotPhoto).where(eq(spotPhoto.spotId, spotId)).orderBy(asc(spotPhoto.position))).map((row) => row.id);

  beforeAll(async () => {
    db = (await database!).db;
    [rider, curator, owner] = [await createRider(db, "Rider"), await createRider(db, "Curator"), await createRider(db, "Owner")];
    await db.insert(city).values({ ...home, name: `E2E Notes ${tag}`, countryCode: "GB", area: sql`ST_Multi(ST_MakeEnvelope(-0.125, 51.50, -0.105, 51.51, 4326))` });
    await db.update(user).set({ role: "editor" }).where(eq(user.id, curator.userId));
    await db.insert(cityEditor).values({ cityId: home.id, userId: curator.userId });
  });

  afterAll(async () => {
    await db.delete(submission).where(inArray(submission.id, made.submissions));
    await db.delete(spot).where(inArray(spot.id, made.spots));
    await db.delete(photoUpload).where(inArray(photoUpload.id, made.uploads));
    await db.delete(city).where(eq(city.id, home.id));
    await db.delete(user).where(inArray(user.id, [rider, curator, owner].map((who) => who.userId)));
    await (await database!).close();
  });

  test("a note longer than 140 characters is refused; a trimmed one is kept, shown in the history and used as the push body", async () => {
    const id = await submitSpot([]);
    const long = await approve(id, { note: "x".repeat(141) });
    expect([long.status, long.body.error?.code]).toEqual([422, "validation_failed"]);

    const approved = await approve(id, { note: "  Great angle  " });
    expect(approved.status).toBe(200);
    const decided = SubmissionSchema.parse(approved.body.data);
    expect(decided.reviewNote).toBe("Great angle");
    expect((await fromHistory(id)).reviewNote).toBe("Great angle");
    expect((await reviewResultNotice(db, decided))?.body).toBe("“Great angle” · a curator");
    made.spots.push(decided.spotId!);

    expect((await call(`/v1/review/${id}/undo`, json("POST", curator, {}))).status).toBe(200);
    expect((await fromHistory(id)).reviewNote).toBeNull();
  });

  test("approving, undoing and approving again pushes once: the key is the decision's", async () => {
    const pushes = pushRecorder();
    const id = await submitSpot([]);
    expect((await pushes.call(`/v1/review/${id}/approve`, await approveRequest(id, { note: "First look" }))).status).toBe(200);
    expect((await pushes.call(`/v1/review/${id}/approve`, await approveRequest(id, { note: "First look" }))).status).toBe(200);
    expect((await call(`/v1/review/${id}/undo`, json("POST", curator, {}))).status).toBe(200);
    const again = await pushes.call(`/v1/review/${id}/approve`, await approveRequest(id, { note: "Second look" }));
    expect(again.status).toBe(200);
    made.spots.push(SubmissionSchema.parse(again.body.data).spotId!);
    const toRider = pushes.sent.filter((push) => push.to?.includes(rider.userId));
    expect(toRider).toHaveLength(3);
    expect(new Set(toRider.map((push) => push.idempotencyKey))).toEqual(new Set([`review-result-${id}-approved-0`]));
  });

  test("a real reversal pushes again: approve, undo, reject, undo, approve is three pushes", async () => {
    const pushes = pushRecorder();
    const id = await submitSpot([]);
    const undo = async () => expect((await call(`/v1/review/${id}/undo`, json("POST", curator, {}))).status).toBe(200);
    expect((await pushes.call(`/v1/review/${id}/approve`, await approveRequest(id))).status).toBe(200);
    await undo();
    const rejected = await pushes.call(`/v1/review/${id}/reject`, json("POST", curator, { reason: "duplicate", seenUpdatedAt: await seen(id) }));
    expect(rejected.status).toBe(200);
    await undo();
    const approved = await pushes.call(`/v1/review/${id}/approve`, await approveRequest(id));
    expect(approved.status).toBe(200);
    made.spots.push(SubmissionSchema.parse(approved.body.data).spotId!);
    expect(pushes.sent.filter((push) => push.to?.includes(rider.userId)).map((push) => push.idempotencyKey)).toEqual([
      `review-result-${id}-approved-0`,
      `review-result-${id}-rejected-1`,
      `review-result-${id}-approved-1`,
    ]);
  });

  test("the spot's owner's note says it's theirs; a submitter who blocked the owner gets the plain body", async () => {
    const pushes = pushRecorder();
    const spotId = await bareSpot(0, owner.userId);
    const suggest = async (title: string) => {
      const id = newId();
      expect((await call(`/v1/spot-edits/${id}`, json("PUT", rider, { spotId, changes: { title } }))).status).toBe(200);
      return id;
    };
    const ownerApproves = async (id: string, note: string) => {
      const answer = await pushes.call(`/v1/review/${id}/approve`, await approveRequest(id, { note }, owner));
      expect(answer.status).toBe(200);
      return pushes.sent.findLast((push) => push.idempotencyKey === `review-result-${id}-approved-0`)?.body;
    };
    expect(await ownerApproves(await suggest("Owner Bank"), "Thanks for this")).toBe("“Thanks for this” · the spot's owner");

    expect((await call(`/v1/me/blocks/${owner.userId}`, { method: "PUT", headers: rider.bearer })).status).toBe(200);
    try {
      expect(await ownerApproves(await suggest("Owner Bank II"), "Not for you")).toBe("The spot's owner approved it");

      const videoId = crypto.randomUUID();
      const externalId = crypto.randomUUID().slice(0, 11);
      await db.insert(spotVideo).values({ id: videoId, spotId, provider: "youtube", externalId, url: `https://www.youtube.com/watch?v=${externalId}`, submittedBy: rider.userId });
      const [row] = await db.select({ updatedAt: spotVideo.updatedAt }).from(spotVideo).where(eq(spotVideo.id, videoId));
      const video = await pushes.call(`/v1/review/videos/${videoId}/approve`, json("POST", owner, { seenUpdatedAt: row!.updatedAt.toISOString(), note: "Not for you either" }));
      expect(video.status).toBe(200);
      expect(pushes.sent.findLast((push) => push.idempotencyKey === `video-result-${videoId}-approved-0`)?.body).toBe("The spot's owner approved it");
    } finally {
      await call(`/v1/me/blocks/${owner.userId}`, { method: "DELETE", headers: rider.bearer });
    }
  });

  test("without a note, or with a blank one, the push says who approved it", async () => {
    const id = await submitSpot([]);
    const decided = SubmissionSchema.parse((await approve(id, { note: "   " })).body.data);
    made.spots.push(decided.spotId!);
    expect(decided.reviewNote).toBeNull();
    expect((await reviewResultNotice(db, decided))?.body).toBe("A curator approved it");
  });

  test("a new spot's photos: its uploads while pending; once approved, those on the spot, first photos and the cover", async () => {
    const [first, second, third] = [await uploadPhoto(), await uploadPhoto(), await uploadPhoto()];
    const id = await submitSpot([first!, second!, third!]);
    const pending = await fromHistory(id);
    expect([pending.photoCount, pending.photoKeys, pending.firstPhotos, pending.isCover]).toEqual([3, [await keyOf(first!), await keyOf(second!), await keyOf(third!)], false, false]);

    const decided = SubmissionSchema.parse((await approve(id, { edits: { photoIds: [second, first] } })).body.data);
    made.spots.push(decided.spotId!);
    const approved = await fromHistory(id);
    expect([approved.photoCount, approved.photoKeys, approved.firstPhotos, approved.isCover]).toEqual([2, [await keyOf(second!), await keyOf(first!)], true, true]);
    expect(await approvedPhotoCount(id)).toBe(2);
  });

  test("an edit bringing the first photos to a bare spot says so; added after others' photos, it neither leads nor is first", async () => {
    const bare = await bareSpot();
    const photo = await uploadPhoto();
    const first = newId();
    expect((await call(`/v1/spot-edits/${first}`, json("PUT", rider, { spotId: bare, changes: {}, photos: [upload(photo)] }))).status).toBe(200);
    expect((await approve(first)).status).toBe(200);
    expect(await fromHistory(first)).toMatchObject({ photoCount: 1, photoKeys: [await keyOf(photo)], firstPhotos: true, isCover: true });

    const busy = await bareSpot(2);
    const later = await uploadPhoto();
    const appended = newId();
    expect((await call(`/v1/spot-edits/${appended}`, json("PUT", rider, { spotId: busy, changes: {}, photos: [upload(later)] }))).status).toBe(200);
    expect((await approve(appended)).status).toBe(200);
    expect(await fromHistory(appended)).toMatchObject({ photoCount: 1, firstPhotos: false, isCover: false });

    const lead = await uploadPhoto();
    const reordered = newId();
    const base = await spotPhotoIds(busy);
    const photoEdit = { base, order: [lead, ...base] };
    expect((await call(`/v1/spot-edits/${reordered}`, json("PUT", rider, { spotId: busy, changes: {}, photos: [upload(lead)], photoEdit }))).status).toBe(200);
    expect((await approve(reordered)).status).toBe(200);
    expect(await fromHistory(reordered)).toMatchObject({ photoCount: 1, firstPhotos: false, isCover: true });
    expect(await fromHistory(appended)).toMatchObject({ isCover: false });
  });

  test("an approval credits only the photos it put on the spot: a re-sent upload already there, deselected, earns nothing", async () => {
    const [shown, fresh] = [await uploadPhoto(), await uploadPhoto()];
    const spotId = SubmissionSchema.parse((await approve(await submitSpot([shown!]))).body.data).spotId!;
    made.spots.push(spotId);
    const id = newId();
    expect((await call(`/v1/spot-edits/${id}`, json("PUT", rider, { spotId, changes: {}, photos: [upload(shown!), upload(fresh!)] }))).status).toBe(200);
    expect((await approve(id, { edits: { photoIds: [fresh] } })).status).toBe(200);
    expect(await approvedPhotoCount(id)).toBe(1);
    expect(await fromHistory(id)).toMatchObject({ photoCount: 1, photoKeys: [await keyOf(fresh!)], firstPhotos: false });
  });

  test("recorded photo ids that don't match the approved count are an older approval's: the history matches by key", async () => {
    const photo = await uploadPhoto();
    const id = await submitSpot([photo!]);
    made.spots.push(SubmissionSchema.parse((await approve(id)).body.data).spotId!);
    await db.update(submission).set({ publishedPhotoIds: ["left-by-1", "left-by-2"] }).where(eq(submission.id, id));
    expect(await fromHistory(id)).toMatchObject({ photoCount: 1, photoKeys: [await keyOf(photo!)] });
  });

  test("of two approvals bringing photos to a bare spot at once, only one gets first photos", async () => {
    const bare = await bareSpot();
    const ids = [newId(), newId()];
    for (const id of ids) {
      const photo = await uploadPhoto();
      expect((await call(`/v1/spot-edits/${id}`, json("PUT", rider, { spotId: bare, changes: {}, photos: [upload(photo)] }))).status).toBe(200);
    }
    const requests = await Promise.all(ids.map((id) => approveRequest(id)));
    const answers = await Promise.all(ids.map((id, index) => call(`/v1/review/${id}/approve`, requests[index])));
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const firsts = await db.select({ firstPhotos: submission.firstPhotos }).from(submission).where(inArray(submission.id, ids));
    expect(firsts.filter((row) => row.firstPhotos)).toHaveLength(1);
  });

  test("a fact-only edit adds no photos; an approval stores how many photos it put on the spot, and an undo clears that and first photos", async () => {
    const bare = await bareSpot();
    const facts = newId();
    expect((await call(`/v1/spot-edits/${facts}`, json("PUT", rider, { spotId: bare, changes: { title: "Bare Bank II" } }))).status).toBe(200);
    expect((await approve(facts)).status).toBe(200);
    expect(await fromHistory(facts)).toMatchObject({ photoCount: 0, photoKeys: [], firstPhotos: false, isCover: false });

    const photo = await uploadPhoto();
    const id = newId();
    expect((await call(`/v1/spot-edits/${id}`, json("PUT", rider, { spotId: bare, changes: {}, photos: [upload(photo)] }))).status).toBe(200);
    expect((await approve(id)).status).toBe(200);
    expect(await approvedPhotoCount(id)).toBe(1);
    expect((await call(`/v1/review/${id}/undo`, json("POST", curator, {}))).status).toBe(200);
    expect(await fromHistory(id)).toMatchObject({ status: "pending", photoCount: 1, firstPhotos: false, isCover: false });
    expect(await approvedPhotoCount(id)).toBe(0);
  });

  test("a rider reads their own videos' decisions and notes in the history; nobody else does; an undo clears the note", async () => {
    const pushes = pushRecorder();
    const spotId = await bareSpot(0, owner.userId);
    const videoId = crypto.randomUUID();
    const externalId = crypto.randomUUID().slice(0, 11);
    await db.insert(spotVideo).values({ id: videoId, spotId, provider: "youtube", externalId, url: `https://www.youtube.com/watch?v=${externalId}`, submittedBy: rider.userId });
    const videosOf = async (as: Rider) => {
      const history = await call("/v1/me/submissions", { headers: as.bearer });
      return ((history.body.data as { videos?: unknown[] }).videos ?? []).map((row) => MyVideoSchema.parse(row));
    };
    expect((await videosOf(rider)).find((video) => video.id === videoId)).toMatchObject({ status: "pending", reviewNote: null, spot: { id: spotId, title: "Bare Bank" } });

    const [row] = await db.select({ updatedAt: spotVideo.updatedAt }).from(spotVideo).where(eq(spotVideo.id, videoId));
    const approved = await pushes.call(`/v1/review/videos/${videoId}/approve`, json("POST", owner, { seenUpdatedAt: row!.updatedAt.toISOString(), note: "Sick line" }));
    expect(approved.status).toBe(200);
    expect(pushes.sent.map((push) => [push.idempotencyKey, push.body])).toEqual([[`video-result-${videoId}-approved-0`, "“Sick line” · the spot's owner"]]);
    expect((await videosOf(rider)).find((video) => video.id === videoId)).toMatchObject({ status: "approved", reviewNote: "Sick line" });
    for (const someoneElse of [owner, curator]) expect((await videosOf(someoneElse)).map((video) => video.id)).not.toContain(videoId);

    expect((await call(`/v1/review/videos/${videoId}/undo`, json("POST", owner, {}))).status).toBe(200);
    expect((await videosOf(rider)).find((video) => video.id === videoId)).toMatchObject({ status: "pending", reviewNote: null });
  });

  test("a video's note is kept on it and used as the push body", async () => {
    const spotId = await bareSpot();
    const videoId = crypto.randomUUID();
    const externalId = crypto.randomUUID().slice(0, 11);
    await db.insert(spotVideo).values({ id: videoId, spotId, provider: "youtube", externalId, url: `https://www.youtube.com/watch?v=${externalId}`, submittedBy: rider.userId });
    const [row] = await db.select({ updatedAt: spotVideo.updatedAt }).from(spotVideo).where(eq(spotVideo.id, videoId));
    const approved = await call(`/v1/review/videos/${videoId}/approve`, json("POST", curator, { seenUpdatedAt: row!.updatedAt.toISOString(), note: "Clean line" }));
    expect(approved.status).toBe(200);
    const decided = VideoSubmissionSchema.parse(approved.body.data);
    expect(decided.reviewNote).toBe("Clean line");
    expect((await videoResultNotice(db, decided))?.body).toBe("“Clean line” · a curator");
  });
});
