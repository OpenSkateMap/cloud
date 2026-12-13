import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Database, openDatabase, schema } from "@openskatemap/db";
import { eq, inArray, like, or } from "drizzle-orm";
import { createApp } from "../src/app.ts";
import { pendingChanges, reviewQueueNotice } from "../src/services/notifications.ts";
import { saveCollection } from "../src/services/collections.ts";
import { loadSubmissions } from "../src/services/submissions.ts";
import { bindings, executionContext } from "../test/support.ts";
import { pkce, resultOf, rpc } from "./mcp-support.ts";
import { createRider, e2eUrl, photosBucket } from "./support.ts";

const { collection, oauthClient, spot, spotVideo, submission, testAccount, user } = schema;

const origin = "http://localhost:8787";
const clientId = `https://agent-${crypto.randomUUID().slice(0, 8)}.e2e.dev/oauth/client.json`;
const redirectUri = "https://claude.ai/api/mcp/auth_callback";
const publicSpot = `e2e-reviewer-${crypto.randomUUID().slice(0, 8)}`;
const password = "e2e-reviewer-password-0123456789";
// `app.request` serves paths from http://localhost: the forms accept only their own origin.
const formHeaders = (cookie: string) => ({ "content-type": "application/x-www-form-urlencoded", cookie, origin: "http://localhost" });

const app = createApp({ placeLookup: null });

describe.skipIf(!e2eUrl)("the app-directory reviewer signs in with a password; their contributions stay hidden (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const realFetch = globalThis.fetch;
  let db: Database;
  let reviewer: Awaited<ReturnType<typeof createRider>>;
  let rider: Awaited<ReturnType<typeof createRider>>;
  let admin: Awaited<ReturnType<typeof createRider>>;
  let reviewerEmail = "";
  let accessToken = "";
  const collectionId = crypto.randomUUID();
  const contributions: { spot?: string; edit?: string; video?: string } = {};

  const env = (extra: Record<string, unknown> = {}) =>
    bindings({ HYPERDRIVE: { connectionString: e2eUrl }, PHOTOS: photosBucket, REVIEWER_EMAIL: reviewerEmail, REVIEWER_PASSWORD: password, ...extra });

  async function raw(path: string, init: RequestInit = {}, extra: Record<string, unknown> = {}) {
    const { ctx, settle } = executionContext();
    const response = await app.request(path, init, env(extra), ctx);
    const text = await response.text();
    await settle();
    return { status: response.status, headers: response.headers, text };
  }
  const tool = async (name: string, args: Record<string, unknown>, token: string | undefined = accessToken) =>
    resultOf((await raw("/mcp", rpc(token, "tools/call", { name, arguments: args }))).text);

  async function openConnectPage(extra: Record<string, unknown> = {}) {
    const { verifier, challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "offline_access spots:write",
      state: "e2e-reviewer",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${origin}/mcp`,
    });
    const login = new URL((await raw(`/api/auth/oauth2/authorize?${query}`)).headers.get("location") ?? "");
    const page = await raw(`${login.pathname}${login.search}`, {}, extra);
    const code = /data-status="\/oauth\/connect\/status\?code=([A-Z0-9]{8})"/.exec(page.text)?.[1] ?? "";
    const cookie = (page.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    return { page, code, cookie, verifier };
  }
  const signIn = (code: string, cookie: string, email: string, secret: string, extra: Record<string, unknown> = {}) =>
    raw("/oauth/connect/reviewer", { method: "POST", headers: formHeaders(cookie), body: new URLSearchParams({ code, email, password: secret }) }, extra);

  beforeAll(async () => {
    db = (await database!).db;
    [reviewer, rider, admin] = [await createRider(db, "E2E Reviewer"), await createRider(db, "E2E Rider"), await createRider(db, "E2E Admin")];
    reviewerEmail = `${reviewer.userId}@example.com`;
    await db.insert(testAccount).values({ userId: reviewer.userId });
    await db.update(user).set({ role: "admin" }).where(eq(user.id, admin.userId));
    await db.insert(spot).values({ id: publicSpot, title: "E2E Public Ledge", kind: "street", location: { latitude: -36.5, longitude: 149.5 } });
    (await saveCollection(db, reviewer.userId, collectionId, { name: "Review samples", description: "", visibility: "private" }))._unsafeUnwrap();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === clientId) {
        return Response.json({
          client_id: clientId,
          client_name: "E2E Agent",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    const people = [reviewer, rider, admin].map((who) => who.userId);
    const made = await db.select({ id: submission.spotId }).from(submission).where(inArray(submission.submittedBy, people));
    await db.delete(submission).where(inArray(submission.submittedBy, people));
    await db.delete(spotVideo).where(eq(spotVideo.spotId, publicSpot));
    await db.delete(spot).where(inArray(spot.id, [publicSpot, ...made.flatMap((row) => (row.id ? [row.id] : []))]));
    await db.delete(collection).where(eq(collection.ownerId, reviewer.userId));
    await db.delete(user).where(or(inArray(user.id, people)));
    await db.delete(oauthClient).where(like(oauthClient.clientId, "https://agent-%.e2e.dev/%"));
    await (await database!).close();
  });

  test("the connect page links to the reviewer sign-in only while it's configured", async () => {
    const off = await openConnectPage({ REVIEWER_EMAIL: undefined, REVIEWER_PASSWORD: undefined });
    expect(off.page.text).not.toContain("Reviewer sign-in");
    const on = await openConnectPage();
    expect(on.page.text).toContain(`href="/oauth/connect/reviewer?code=${on.code}">Reviewer sign-in</a>`);
    expect(on.page.text).toContain(`<p class="origin">${new URL(clientId).hostname}, returns to claude.ai</p>`);
    const form = await raw(`/oauth/connect/reviewer?code=${on.code}`, { headers: { cookie: on.cookie } });
    expect(form.status).toBe(200);
    expect(form.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(form.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    // A browser sends `Origin: null` under `no-referrer`, which the same-origin check would refuse.
    expect(form.headers.get("referrer-policy")).toBe("same-origin");
    expect((await raw(`/oauth/connect/reviewer?code=${on.code}`, {}, { REVIEWER_PASSWORD: "too-short" })).status).toBe(404);
  });

  test("the password works only for the reviewer's test account, from the browser that opened the code", async () => {
    const { code, cookie } = await openConnectPage();
    expect((await signIn(code, "", reviewerEmail, password)).status).toBe(404);
    expect((await signIn(code, `osm_connect_${code}=guess`, reviewerEmail, password)).status).toBe(404);
    const wrong = await signIn(code, cookie, reviewerEmail, `${password}!`);
    expect([wrong.status, wrong.text.includes("don't match")]).toEqual([401, true]);
    expect((await signIn(code, cookie, `${rider.userId}@example.com`, password)).status).toBe(401);
    // Pointed at a real rider's address, the same password still opens nothing: only test accounts answer to it.
    expect((await signIn(code, cookie, `${rider.userId}@example.com`, password, { REVIEWER_EMAIL: `${rider.userId}@example.com` })).status).toBe(401);
    const crossSite = await raw("/oauth/connect/reviewer", {
      method: "POST",
      headers: { ...formHeaders(cookie), origin: "https://evil.example" },
      body: new URLSearchParams({ code, email: reviewerEmail, password }),
    });
    expect(crossSite.status).toBe(403);
    const limited = await signIn(code, cookie, reviewerEmail, password, { AUTH_LIMITER: { limit: async () => ({ success: false }) } });
    expect(limited.status).toBe(429);
  });

  test("signed in, the reviewer sees what the agent gets and allows it; the agent gets a token", async () => {
    const { code, cookie, verifier } = await openConnectPage();
    const consent = await signIn(code, cookie, reviewerEmail.toUpperCase(), password);
    expect(consent.status).toBe(200);
    expect(consent.text).toContain("Add spots, edits and videos as E2E Reviewer");
    expect(consent.text).toContain("Stay connected until you disconnect it");
    const grant = /name="grant" value="([^"]+)"/.exec(consent.text)?.[1] ?? "";
    const decide = (grantValue: string) =>
      raw("/oauth/connect/reviewer/consent", { method: "POST", headers: formHeaders(cookie), body: new URLSearchParams({ code, grant: grantValue, decision: "allow" }) });
    expect((await decide(`${grant}x`)).status).toBe(404);
    const decided = await decide(grant);
    expect(decided.status).toBe(200);
    expect(decided.text).toContain(`data-status="/oauth/connect/status?code=${code}"`);
    expect((await decide(grant)).status).toBe(404);

    const approved = JSON.parse((await raw(`/oauth/connect/status?code=${code}`, { headers: { cookie } })).text);
    expect(approved.state).toBe("approved");
    const callback = new URL(approved.redirect);
    const token = await raw("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: callback.searchParams.get("code") ?? "",
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }),
    });
    expect(token.status).toBe(200);
    accessToken = JSON.parse(token.text).access_token;
  });

  test("the reviewer's writes are stored, shown back to them, and never reach curators, notices or the public", async () => {
    const added = await tool("add_spot", { title: "E2E Reviewer Spot", spotKind: "street", latitude: -37.1, longitude: 148.1 });
    expect(added.structuredContent).toMatchObject({ status: "pending" });
    contributions.spot = added.structuredContent?.submissionId as string;
    const edited = await tool("edit_spot", { spotId: publicSpot, changes: { condition: "busty" } });
    expect(edited.structuredContent).toMatchObject({ status: "pending" });
    contributions.edit = edited.structuredContent?.submissionId as string;
    const video = await tool("add_video", { spotId: publicSpot, url: "https://www.instagram.com/reel/E2eReviewerClip1/" });
    expect(video.structuredContent).toMatchObject({ status: "pending" });
    contributions.video = video.structuredContent?.videoId as string;
    const privateSpot = await tool("add_spot", { title: "E2E Reviewer Private", spotKind: "plaza", latitude: -37.2, longitude: 148.2, collectionId });
    expect(privateSpot.structuredContent).toMatchObject({ status: "approved" });
    const shown = await tool("get_spot", { spotId: privateSpot.structuredContent?.spotId });
    expect(shown.structuredContent).toMatchObject({ title: "E2E Reviewer Private" });
    const mine = (await tool("my_contributions", {})).structuredContent as { submissions: unknown[]; videos: unknown[] };
    expect([mine.submissions.length, mine.videos.length]).toEqual([3, 1]);

    const queue = JSON.parse((await raw("/v1/review/queue", { headers: admin.bearer })).text).data as { items: { id: string }[]; videos: { id: string }[] };
    const queued = [...queue.items, ...queue.videos].map((item) => item.id);
    expect(queued).not.toContain(contributions.spot);
    expect(queued).not.toContain(contributions.edit);
    expect(queued).not.toContain(contributions.video);

    const [saved] = await loadSubmissions(db, eq(submission.id, contributions.spot!));
    const approve = await raw(`/v1/review/${contributions.spot}/approve`, {
      method: "POST",
      headers: { ...admin.bearer, "content-type": "application/json" },
      body: JSON.stringify({ seenUpdatedAt: saved!.updatedAt }),
    });
    expect(approve.status).toBe(403);
    const [videoRow] = await db.select({ updatedAt: spotVideo.updatedAt }).from(spotVideo).where(eq(spotVideo.id, contributions.video!));
    const approveVideo = await raw(`/v1/review/videos/${contributions.video}/approve`, {
      method: "POST",
      headers: { ...admin.bearer, "content-type": "application/json" },
      body: JSON.stringify({ seenUpdatedAt: videoRow!.updatedAt.toISOString() }),
    });
    expect(approveVideo.status).toBe(403);

    expect(await reviewQueueNotice(db, saved!, reviewer.userId)).toBeUndefined();
    const escalated = (await pendingChanges(db, new Date(Date.now() + 4 * 86_400_000))).map((change) => change.id);
    expect(escalated).not.toContain(contributions.spot);
    expect(escalated).not.toContain(contributions.video);

    const searched = (await tool("search_spots", { query: "E2E Reviewer" }, undefined)).structuredContent as { spots: unknown[] };
    expect(searched.spots).toEqual([]);
    const [condition] = await db.select({ condition: spot.condition }).from(spot).where(eq(spot.id, publicSpot));
    expect(condition?.condition).toBe("skateable");
  });

  test("the reviewer's spot checks count for them only", async () => {
    const checked = await raw(`/v1/spots/${publicSpot}/checks`, {
      method: "POST",
      headers: { ...reviewer.bearer, "content-type": "application/json" },
      body: JSON.stringify({ answer: "skateable" }),
    });
    expect(checked.status).toBe(200);
    const asRider = JSON.parse((await raw(`/v1/spots?ids=${publicSpot}`, { headers: rider.bearer })).text).data.spots[0];
    expect(asRider).toMatchObject({ lastCheckedAt: null, checksLast30Days: 0 });
    const asReviewer = JSON.parse((await raw(`/v1/spots?ids=${publicSpot}`, { headers: reviewer.bearer })).text).data.spots[0];
    expect(asReviewer.myLastCheckedAt).toBeString();
  });
  test("the reviewer's never-decided writes don't block a rider's report or the same clip", async () => {
    const knobbed = await tool("edit_spot", { spotId: publicSpot, changes: { condition: "knobbed" } });
    expect(knobbed.structuredContent).toMatchObject({ status: "pending" });
    const report = await raw(`/v1/spots/${publicSpot}/checks`, {
      method: "POST",
      headers: { ...rider.bearer, "content-type": "application/json" },
      body: JSON.stringify({ answer: "knobbed" }),
    });
    expect(report.status).toBe(200);
    expect(JSON.parse(report.text).data.editId).toBeString();

    const sameClip = await raw(`/v1/spots/${publicSpot}/videos/${crypto.randomUUID()}`, {
      method: "PUT",
      headers: { ...rider.bearer, "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.instagram.com/reel/E2eReviewerClip1/" }),
    });
    expect(sameClip.status).toBe(200);
  });
});
