import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Database, openDatabase, schema } from "@openskatemap/db";
import { eq, inArray, like } from "drizzle-orm";
import { createApp } from "../src/app.ts";
import { bindings, executionContext } from "../test/support.ts";
import { pkce, resultOf, rpc } from "./mcp-support.ts";
import { createRider, e2eUrl, photosBucket } from "./support.ts";

const { oauthClient, photoUpload, spot, spotVideo, submission, user } = schema;

const origin = "http://localhost:8787";
const clientId = `https://agent-${crypto.randomUUID().slice(0, 8)}.e2e.dev/oauth/client.json`;
const redirectUri = "http://127.0.0.1:33418/callback";
const photoUrl = "https://photos.e2e.dev/ledge.jpg";
const publishedSpot = `e2e-mcp-${crypto.randomUUID().slice(0, 8)}`;

// The smallest baseline JPEG: one 8 × 8 grey block.
const tinyJpeg = Uint8Array.from(
  atob(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AH//Z",
  ),
  (character) => character.charCodeAt(0),
);

/** Images as the Worker sees it: hands the JPEG back, and 8 × 8 grey pixels for the preview. */
const fakeImages = {
  input: () => {
    const chain = {
      transform: () => chain,
      output: async (options: { format: string }) => ({
        response: () => new Response(options.format === "rgba" ? new Uint8Array(8 * 8 * 4).fill(128) : tinyJpeg),
      }),
    };
    return chain;
  },
};

const app = createApp({ placeLookup: null });
// Analytics on, as in production: the tools' events need the rider on the request's context.
const env = bindings({ HYPERDRIVE: { connectionString: e2eUrl }, PHOTOS: photosBucket, IMAGES: fakeImages, POSTHOG_PROJECT_TOKEN: "phc_e2e" });

async function raw(path: string, init: RequestInit = {}) {
  const { ctx, settle } = executionContext();
  const response = await app.request(path, init, env, ctx);
  const text = await response.text();
  await settle();
  return { status: response.status, headers: response.headers, text };
}

describe.skipIf(!e2eUrl)("MCP over OAuth, approved on the phone (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const realFetch = globalThis.fetch;
  let db: Database;
  let rider: Awaited<ReturnType<typeof createRider>>;
  let accessToken = "";
  let connectCode = "";
  let browserCookie = "";

  beforeAll(async () => {
    db = (await database!).db;
    rider = await createRider(db, "Agent Rider");
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === clientId) {
        return Response.json({
          client_id: clientId,
          client_name: "E2E Agent",
          client_uri: "https://e2e.dev",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        });
      }
      if (url === photoUrl) return new Response(tinyJpeg, { headers: { "content-type": "image/jpeg" } });
      if (new URL(url).hostname.endsWith("posthog.com")) return Response.json({ status: "Ok" });
      return realFetch(input, init);
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    const spots = await db.select({ id: submission.spotId }).from(submission).where(eq(submission.submittedBy, rider.userId));
    await db.delete(submission).where(eq(submission.submittedBy, rider.userId));
    await db.delete(photoUpload).where(eq(photoUpload.uploadedBy, rider.userId));
    const spotIds = spots.flatMap((row) => (row.id ? [row.id] : []));
    await db.delete(spotVideo).where(eq(spotVideo.spotId, publishedSpot));
    await db.delete(spot).where(inArray(spot.id, [...spotIds, publishedSpot]));
    await db.delete(user).where(eq(user.id, rider.userId));
    await db.delete(oauthClient).where(like(oauthClient.clientId, "https://agent-%.e2e.dev/%"));
    await (await database!).close();
  });

  test("discovery names the resource, this server as its issuer, CIMD and S256", async () => {
    const resource = JSON.parse((await raw("/.well-known/oauth-protected-resource/mcp")).text);
    expect(resource).toMatchObject({ resource: `${origin}/mcp`, authorization_servers: [`${origin}/api/auth`], scopes_supported: ["spots:write"] });
    const server = JSON.parse((await raw("/.well-known/oauth-authorization-server/api/auth")).text);
    expect(server).toMatchObject({ issuer: `${origin}/api/auth`, client_id_metadata_document_supported: true, code_challenge_methods_supported: ["S256"] });
    expect(server.registration_endpoint).toBeUndefined();
    expect(server.token_endpoint_auth_methods_supported).toContain("none");
  });

  test("anyone may list tools and search; a write without a token answers 401 pointing at the metadata", async () => {
    const listed = await raw("/mcp", rpc(undefined, "tools/list", {}));
    expect(listed.status).toBe(200);
    const names = (JSON.parse(/^data: (.*)$/m.exec(listed.text)?.[1] ?? listed.text).result.tools as { name: string; title: string; annotations: object }[]).map(
      (tool) => [tool.name, Boolean(tool.title), Boolean(tool.annotations)],
    );
    expect(names).toEqual([
      ["search_spots", true, true],
      ["get_spot", true, true],
      ["add_spot", true, true],
      ["edit_spot", true, true],
      ["add_video", true, true],
      ["my_contributions", true, true],
    ]);
    const write = await raw("/mcp", rpc(undefined, "tools/call", { name: "add_spot", arguments: { title: "x", spotKind: "street", latitude: 1, longitude: 1 } }));
    expect(write.status).toBe(401);
    expect(write.headers.get("www-authenticate")).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
  });

  test("the authorize step sends the browser to the approve-on-your-phone page, which the app approves", async () => {
    const { verifier, challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "offline_access spots:write",
      state: "e2e-state",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${origin}/mcp`,
    });
    const authorize = await raw(`/api/auth/oauth2/authorize?${query}`);
    expect(authorize.status).toBe(302);
    const login = new URL(authorize.headers.get("location") ?? "");
    expect(login.pathname).toBe("/oauth/connect");

    const page = await raw(`${login.pathname}${login.search}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    expect(page.text).toContain("E2E Agent");
    expect(page.text).toContain(`<p class="origin">${new URL(clientId).hostname}, returns to 127.0.0.1</p>`);
    expect(page.text).not.toContain("Reviewer sign-in");
    connectCode = /data-status="\/oauth\/connect\/status\?code=([A-Z0-9]{8})"/.exec(page.text)?.[1] ?? "";
    expect(page.text).toContain(`openskatemap://connect/${connectCode}`);
    browserCookie = (page.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const pending = await raw(`/oauth/connect/status?code=${connectCode}`, { headers: { cookie: browserCookie } });
    expect(JSON.parse(pending.text)).toEqual({ state: "pending" });

    const shown = await raw(`/v1/connect/${connectCode.slice(0, 4)}-${connectCode.slice(4)}`, { headers: rider.bearer });
    expect(JSON.parse(shown.text).data).toEqual({
      clientName: "E2E Agent",
      clientHost: new URL(clientId).hostname,
      redirectHost: "127.0.0.1",
      clientUri: "https://e2e.dev",
      logoUri: null,
      scopes: ["offline_access", "spots:write"],
    });
    expect((await raw(`/v1/connect/${connectCode}/approve`, { method: "POST", headers: rider.bearer })).status).toBe(204);
    expect((await raw(`/v1/connect/${connectCode}/deny`, { method: "POST", headers: rider.bearer })).status).toBe(404);

    const someoneElse = await raw(`/oauth/connect/status?code=${connectCode}`, { headers: { cookie: `osm_connect_${connectCode}=guess` } });
    expect(JSON.parse(someoneElse.text)).toEqual({ state: "expired" });
    const approved = JSON.parse((await raw(`/oauth/connect/status?code=${connectCode}`, { headers: { cookie: browserCookie } })).text);
    expect(approved.state).toBe("approved");
    const callback = new URL(approved.redirect);
    expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
    expect(callback.searchParams.get("state")).toBe("e2e-state");
    const again = await raw(`/oauth/connect/status?code=${connectCode}`, { headers: { cookie: browserCookie } });
    expect(JSON.parse(again.text)).toEqual({ state: "expired" });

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
    const tokens = JSON.parse(token.text);
    expect(tokens.refresh_token).toBeString();
    accessToken = tokens.access_token;
  });

  test("the token acts as the rider: a spot with a linked photo waits for review like the app's", async () => {
    const before = await raw("/mcp", rpc(accessToken, "tools/call", { name: "my_contributions", arguments: {} }));
    expect(resultOf(before.text).structuredContent).toMatchObject({ submissions: [], videos: [] });

    const added = await raw(
      "/mcp",
      rpc(accessToken, "tools/call", {
        name: "add_spot",
        arguments: { title: "E2E Agent Ledge", spotKind: "street", latitude: -33.1234, longitude: 151.4321, obstacles: ["Ledge"], photos: [{ download_url: photoUrl }] },
      }),
    );
    const result = resultOf(added.text);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ status: "pending", photos: 1 });
  });

  test("a spot within 50 m of a published one waits for notDuplicateOf; edits and videos go to review", async () => {
    await db.insert(spot).values({ id: publishedSpot, title: "E2E Agent Plaza", kind: "plaza", location: { latitude: -34.5, longitude: 150.5 } });
    const draft = { title: "Same plaza?", spotKind: "plaza", latitude: -34.5002, longitude: 150.5 };
    const refused = resultOf((await raw("/mcp", rpc(accessToken, "tools/call", { name: "add_spot", arguments: draft }))).text);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(publishedSpot);
    const overridden = resultOf((await raw("/mcp", rpc(accessToken, "tools/call", { name: "add_spot", arguments: { ...draft, notDuplicateOf: [publishedSpot] } }))).text);
    expect(overridden.structuredContent).toMatchObject({ status: "pending" });

    const edited = resultOf((await raw("/mcp", rpc(accessToken, "tools/call", { name: "edit_spot", arguments: { spotId: publishedSpot, changes: { condition: "busty" } } }))).text);
    expect(edited.structuredContent).toMatchObject({ status: "pending", changedFields: ["condition"] });
    const video = resultOf(
      (await raw("/mcp", rpc(accessToken, "tools/call", { name: "add_video", arguments: { spotId: publishedSpot, url: "https://www.instagram.com/reel/E2eAgentClip1/" } }))).text,
    );
    expect(video.structuredContent).toMatchObject({ status: "pending" });
    const captioned = (caption: string) =>
      raw("/mcp", rpc(accessToken, "tools/call", { name: "add_video", arguments: { spotId: publishedSpot, videoId: video.structuredContent?.videoId, url: "https://www.instagram.com/reel/E2eAgentClip1/", caption } }));
    expect(resultOf((await captioned("a".repeat(120))).text).structuredContent).toMatchObject({ status: "pending" });
    const tooLong = (await captioned("a".repeat(121))).text;
    expect(tooLong).toContain("120");
    expect(tooLong).not.toContain("Something went wrong on our side");
    const mine = resultOf((await raw("/mcp", rpc(accessToken, "tools/call", { name: "my_contributions", arguments: {} }))).text).structuredContent as {
      submissions: unknown[];
      videos: unknown[];
    };
    expect([mine.submissions.length, mine.videos.length]).toEqual([3, 1]);
  });

  test("revoking the connection in Settings stops its token at once", async () => {
    const listed = JSON.parse((await raw("/v1/me/connections", { headers: rider.bearer })).text).data as { id: string; clientName: string }[];
    expect(listed.map((connection) => connection.clientName)).toEqual(["E2E Agent"]);
    expect((await raw(`/v1/me/connections/${listed[0]!.id}`, { method: "DELETE", headers: rider.bearer })).status).toBe(204);
    expect(JSON.parse((await raw("/v1/me/connections", { headers: rider.bearer })).text).data).toEqual([]);
    const after = await raw("/mcp", rpc(accessToken, "tools/call", { name: "my_contributions", arguments: {} }));
    expect(after.status).toBe(401);
  });
});

describe.skipIf(!e2eUrl)("the spot map (MCP Apps)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const tag = crypto.randomUUID().slice(0, 8);
  const covered = `e2e-map-${tag}-covered`;
  const bare = `e2e-map-${tag}-bare`;
  const near = { latitude: -61.25, longitude: -44.75 };
  let db: Database;
  let rider: Awaited<ReturnType<typeof createRider>>;
  const result = async (method: string, params: Record<string, unknown>) => {
    const { text } = await raw("/mcp", rpc(undefined, method, params));
    return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text).result;
  };

  beforeAll(async () => {
    db = (await database!).db;
    rider = await createRider(db, "Map Rider");
    await db.insert(spot).values([
      { id: covered, title: "E2E Map Ledge", kind: "street", location: { latitude: -61.2501, longitude: -44.7501 }, createdBy: rider.userId },
      { id: bare, title: "E2E Map Plaza", kind: "plaza", location: { latitude: -61.2502, longitude: -44.7502 } },
    ]);
    await db.insert(schema.spotPhoto).values({
      id: `${covered}-photo`,
      spotId: covered,
      r2Key: `photos/${tag}.jpg`,
      width: 1600,
      height: 1200,
      thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI",
      credit: null,
      hasPermission: true,
      uploadedBy: rider.userId,
      position: 0,
    });
  });

  afterAll(async () => {
    await db.delete(spot).where(inArray(spot.id, [covered, bare]));
    await db.delete(user).where(eq(user.id, rider.userId));
    await (await database!).close();
  });

  test("search_spots finds a kind behind 50 nearer spots of another, near a point or by name", async () => {
    const crowd = Array.from({ length: 51 }, (_, index) => ({
      id: `e2e-map-${tag}-crowd-${index}`,
      title: `Crowd ${tag}`,
      kind: index < 50 ? ("street" as const) : ("park" as const),
      location: { latitude: -62.25 + index / 100_000, longitude: -44.75 },
    }));
    await db.insert(spot).values(crowd);
    const near = { latitude: -62.25, longitude: -44.75 };
    const found = async (where: Record<string, unknown>) =>
      ((await result("tools/call", { name: "search_spots", arguments: { ...where, kind: "park" } })).structuredContent.spots as { id: string }[]).map((entry) => entry.id);
    const [byPoint, byName] = [await found({ near }), await found({ query: `Crowd ${tag}`, near })];
    await db.delete(spot).where(inArray(spot.id, crowd.map((entry) => entry.id)));
    expect([byPoint, byName]).toEqual([[crowd[50]!.id], [crowd[50]!.id]]);
  });

  test("search_spots names the map; the map is an MCP App resource allowed only OpenFreeMap and the photo host", async () => {
    const { tools } = (await result("tools/list", {})) as { tools: { name: string; _meta?: Record<string, unknown> }[] };
    const meta = (name: string) => tools.find((tool) => tool.name === name)?._meta;
    expect(meta("search_spots")).toMatchObject({ ui: { resourceUri: "ui://openskatemap/spot-map.html" }, "ui/resourceUri": "ui://openskatemap/spot-map.html" });
    expect(meta("get_spot")?.ui).toBeUndefined();

    const ui = { csp: { connectDomains: ["https://tiles.openfreemap.org"], resourceDomains: ["https://images.openskatemap.app"] }, prefersBorder: true };
    const { resources } = await result("resources/list", {});
    expect(resources).toEqual([expect.objectContaining({ uri: "ui://openskatemap/spot-map.html", mimeType: "text/html;profile=mcp-app", _meta: { ui } })]);
    const { contents } = await result("resources/read", { uri: "ui://openskatemap/spot-map.html" });
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri: "ui://openskatemap/spot-map.html", mimeType: "text/html;profile=mcp-app", _meta: { ui } });
    expect(contents[0].text).toStartWith("<!doctype html>");
  });

  test("search_spots' text is unchanged; its structured answer adds only each spot's public cover", async () => {
    const answer = await result("tools/call", { name: "search_spots", arguments: { near, radiusKm: 1 } });
    const text = JSON.parse(answer.content[0].text) as { spots: Record<string, unknown>[] };
    const fields = ["id", "title", "kind", "condition", "city", "latitude", "longitude", "distanceM", "photoCount", "url"];
    expect(text.spots.map((found) => found.id)).toEqual([covered, bare]);
    for (const found of text.spots) expect(Object.keys(found).sort()).toEqual([...fields].sort());
    const structured = answer.structuredContent as { spots: Record<string, unknown>[] };
    expect(structured.spots).toEqual(text.spots.map((found) => ({ ...found, coverUrl: found.id === covered ? `https://images.openskatemap.app/photos/${tag}.jpg` : null })));
  });
});
