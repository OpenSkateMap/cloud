import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Database, openDatabase, schema } from "@openskatemap/db";
import { eq, like } from "drizzle-orm";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createApp } from "../src/app.ts";
import { bindings, executionContext, testSigningKey } from "../test/support.ts";
import { pkce } from "./mcp-support.ts";
import { createRider, e2eUrl } from "./support.ts";

const { oauthClient, user } = schema;

const origin = "http://localhost:8787";
const clientId = `https://agent-${crypto.randomUUID().slice(0, 8)}.e2e.dev/oauth/client.json`;
const redirectUri = "https://claude.ai/api/mcp/auth_callback";
const SERVICES_ID = "com.ertembiyik.openskatemap.web";
const BUNDLE_ID = "com.ertembiyik.openskatemap";
const GOOGLE_IOS = "e2e-ios.apps.googleusercontent.com";
const GOOGLE_WEB = "e2e-web.apps.googleusercontent.com";
const formHeaders = (cookie: string, from = "http://localhost") => ({ "content-type": "application/x-www-form-urlencoded", cookie, origin: from });

const google = await generateKeyPair("RS256");
const apple = await generateKeyPair("RS256");
const { key } = await testSigningKey();
const googleJwk = { ...(await exportJWK(google.publicKey)), kid: "e2e-google", alg: "RS256", use: "sig" };
const appleJwk = { ...(await exportJWK(apple.publicKey)), kid: "e2e-apple", alg: "RS256", use: "sig" };

const idToken = (key: CryptoKey, kid: string, issuer: string, audience: string, sub: string, claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid }).setIssuer(issuer).setAudience(audience).setSubject(sub).setIssuedAt().setExpirationTime("10m").sign(key);
const googleToken = (audience: string, sub: string, email: string, nonce?: string) =>
  idToken(google.privateKey, "e2e-google", "https://accounts.google.com", audience, sub, { email, email_verified: true, name: "Web Rider", ...(nonce && { nonce }) });
const appleToken = (audience: string, sub: string, email: string, nonce: string) =>
  idToken(apple.privateKey, "e2e-apple", "https://appleid.apple.com", audience, sub, { email, email_verified: "true", nonce });

const mailbox: { to: string; text: string }[] = [];
const app = createApp({ placeLookup: null });
const address = () => `websignin-${crypto.randomUUID()}@example.com`;

describe.skipIf(!e2eUrl)("signing in on the connect page with Apple, Google or an emailed code (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const realFetch = globalThis.fetch;
  let db: Database;
  /** What Google's token endpoint answers next. */
  let googleAnswer: () => Promise<Response> = async () => new Response(null, { status: 400 });
  const googleExchanges: URLSearchParams[] = [];
  const appleExchanges: URLSearchParams[] = [];
  const revocations: URLSearchParams[] = [];
  let exchangedIdentity: string | undefined;

  const env = (extra: Record<string, unknown> = {}) =>
    bindings({
      HYPERDRIVE: { connectionString: e2eUrl },
      APPLE_WEB_SERVICES_ID: SERVICES_ID,
      APPLE_TEAM_ID: key.teamId,
      APPLE_SIGN_IN_KEY_ID: key.keyId,
      APPLE_SIGN_IN_KEY: key.privateKey,
      GOOGLE_CLIENT_IDS: GOOGLE_IOS,
      GOOGLE_WEB_CLIENT_ID: GOOGLE_WEB,
      GOOGLE_WEB_CLIENT_SECRET: "e2e-google-secret",
      SIGN_IN_CODE_DELIVERY: "email",
      EMAIL: {
        async send(mail: { to: string; text: string }) {
          mailbox.push(mail);
          return { messageId: "e2e" };
        },
      },
      ...extra,
    });

  async function raw(path: string, init: RequestInit = {}, extra: Record<string, unknown> = {}) {
    const { ctx, settle } = executionContext();
    const response = await app.request(path, init, env(extra), ctx);
    const text = await response.text();
    await settle();
    return { status: response.status, headers: response.headers, text };
  }
  const cookieOf = (headers: Headers, name: string) =>
    headers
      .getSetCookie()
      .map((line) => line.split(";")[0] ?? "")
      .find((pair) => pair.startsWith(`${name}=`)) ?? "";

  async function openConnectPage(extra: Record<string, unknown> = {}) {
    const { verifier, challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "offline_access spots:write",
      state: "e2e-web",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${origin}/mcp`,
    });
    const login = new URL((await raw(`/api/auth/oauth2/authorize?${query}`)).headers.get("location") ?? "");
    const page = await raw(`${login.pathname}${login.search}`, {}, extra);
    const code = /data-status="\/oauth\/connect\/status\?code=([A-Z0-9]{8})"/.exec(page.text)?.[1] ?? "";
    return { page, code, cookie: cookieOf(page.headers, `osm_connect_${code}`), verifier };
  }

  /** Sends the browser off to the provider; answers the redirect and the cookie both the callback and later forms carry. */
  async function startSignIn(provider: "apple" | "google", code: string, cookie: string) {
    const started = await raw(`/oauth/connect/sign-in/${provider}?code=${code}`, { headers: { cookie } });
    const destination = new URL(started.headers.get("location") ?? "about:blank");
    const flow = cookieOf(started.headers, "osm_connect_sign_in");
    return { started, destination, cookies: `${cookie}; ${flow}` };
  }

  /** Allows on the consent form, claims the decision as the connect script does, and trades the code for a token. */
  async function allowAndFinish(consentText: string, code: string, cookie: string, verifier: string) {
    const grant = /name="grant" value="([^"]+)"/.exec(consentText)?.[1] ?? "";
    const decided = await raw("/oauth/connect/consent", { method: "POST", headers: formHeaders(cookie), body: new URLSearchParams({ code, grant, decision: "allow" }) });
    expect(decided.status).toBe(200);
    const approved = JSON.parse((await raw(`/oauth/connect/status?code=${code}`, { headers: { cookie } })).text);
    expect(approved.state).toBe("approved");
    const callback = new URL(approved.redirect);
    expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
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
    return JSON.parse(token.text) as { access_token: string };
  }

  const consentOwner = async (userId: string) => db.$count(schema.oauthConsent, eq(schema.oauthConsent.userId, userId));

  beforeAll(async () => {
    db = (await database!).db;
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
      if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [googleJwk] });
      if (url === "https://appleid.apple.com/auth/keys") return Response.json({ keys: [appleJwk] });
      if (url === "https://appleid.apple.com/auth/token") {
        appleExchanges.push(new URLSearchParams(String(init?.body)));
        return exchangedIdentity ? Response.json({ id_token: exchangedIdentity, refresh_token: "apple-web-refresh" }) : new Response(null, { status: 400 });
      }
      if (url === "https://appleid.apple.com/auth/revoke") {
        revocations.push(new URLSearchParams(String(init?.body)));
        return new Response(null, { status: 200 });
      }
      if (url === "https://oauth2.googleapis.com/token") {
        googleExchanges.push(new URLSearchParams(String(init?.body ?? "")));
        return googleAnswer();
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await db.delete(user).where(like(user.email, "websignin-%@example.com"));
    await db.delete(schema.verification).where(like(schema.verification.identifier, "email-code:%websignin-%@example.com"));
    await db.delete(oauthClient).where(like(oauthClient.clientId, "https://agent-%.e2e.dev/%"));
    await (await database!).close();
  });

  test("the page offers each configured sign-in beside the app, under the strict policy", async () => {
    const { page, code } = await openConnectPage();
    expect(page.text).toContain(`href="/oauth/connect/sign-in/apple?code=${code}"`);
    expect(page.text).toContain(`href="/oauth/connect/sign-in/google?code=${code}"`);
    expect(page.text).toContain('action="/oauth/connect/email"');
    expect(page.text).toContain('class="qr"');
    const policy = page.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("form-action 'self'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toContain("unsafe-inline");
    expect(page.text).not.toMatch(/<script>|\sstyle=/);
    const noSigningKey = await openConnectPage({ APPLE_SIGN_IN_KEY: undefined });
    expect(noSigningKey.page.text).not.toContain("/oauth/connect/sign-in/apple");
    const off = await openConnectPage({ APPLE_WEB_SERVICES_ID: undefined, GOOGLE_WEB_CLIENT_SECRET: undefined });
    expect(off.page.text).not.toContain("/oauth/connect/sign-in/");
    expect(off.page.text).toContain('action="/oauth/connect/email"');
  });

  test("a sign-in starts only from the browser holding the code, and comes back only with its own state", async () => {
    const { code, cookie } = await openConnectPage();
    expect((await raw(`/oauth/connect/sign-in/google?code=${code}`)).status).toBe(404);
    expect((await raw(`/oauth/connect/sign-in/google?code=${code}`, { headers: { cookie: `osm_connect_${code}=guess` } })).status).toBe(404);
    const { started, destination, cookies } = await startSignIn("google", code, cookie);
    expect(started.status).toBe(302);
    expect(`${destination.origin}${destination.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(destination.searchParams.get("client_id")).toBe(GOOGLE_WEB);
    expect(destination.searchParams.get("redirect_uri")).toBe(`${origin}/oauth/connect/callback/google`);
    expect(destination.searchParams.get("code_challenge_method")).toBe("S256");
    expect(destination.searchParams.get("nonce")).toBeString();
    const state = destination.searchParams.get("state") ?? "";
    expect((await raw(`/oauth/connect/callback/google?code=x&state=${state}`)).status).toBe(400);
    expect((await raw(`/oauth/connect/callback/google?code=x&state=forged`, { headers: { cookie: cookies } })).status).toBe(400);
    const apple = await startSignIn("apple", code, cookie);
    // A flow started for Apple can't finish as Google.
    const appleState = apple.destination.searchParams.get("state") ?? "";
    expect((await raw(`/oauth/connect/callback/google?code=x&state=${appleState}`, { headers: { cookie: apple.cookies } })).status).toBe(400);
  });

  test("Google on the web opens the account the app's Google sign-in made, and the agent gets a token", async () => {
    const email = address();
    const sub = `g-${crypto.randomUUID()}`;
    const fromApp = await raw("/v1/auth/google", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: await googleToken(GOOGLE_IOS, sub, email) }) });
    const appUserId = JSON.parse(fromApp.text).data.user.id as string;

    const { code, cookie, verifier } = await openConnectPage();
    const { destination, cookies } = await startSignIn("google", code, cookie);
    const nonce = destination.searchParams.get("nonce") ?? "";
    googleAnswer = async () => Response.json({ access_token: "g-access", token_type: "Bearer", expires_in: 3600, id_token: await googleToken(GOOGLE_WEB, sub, email, nonce) });
    const consent = await raw(`/oauth/connect/callback/google?code=g-code&state=${destination.searchParams.get("state")}`, { headers: { cookie: cookies } });
    expect(consent.status).toBe(200);
    expect(consent.text).toContain("Connect E2E Agent");
    expect(consent.text).toContain("Add spots, edits and videos as Web Rider");
    const exchange = googleExchanges.at(-1);
    expect(exchange?.get("code")).toBe("g-code");
    expect(exchange?.get("code_verifier")).toBeString();
    await allowAndFinish(consent.text, code, cookie, verifier);
    expect(await consentOwner(appUserId)).toBe(1);
  });

  test("a Google token for another nonce, or an address another account uses, never opens an account", async () => {
    const { code, cookie } = await openConnectPage();
    const first = await startSignIn("google", code, cookie);
    googleAnswer = async () => Response.json({ access_token: "a", token_type: "Bearer", id_token: await googleToken(GOOGLE_WEB, "g-replayed", address(), "someone-elses-nonce") });
    const replayed = await raw(`/oauth/connect/callback/google?code=c&state=${first.destination.searchParams.get("state")}`, { headers: { cookie: first.cookies } });
    expect([replayed.status, replayed.text.includes("confirm it")]).toEqual([400, true]);

    const rider = await createRider(db);
    const second = await startSignIn("google", code, cookie);
    const nonce = second.destination.searchParams.get("nonce") ?? "";
    googleAnswer = async () => Response.json({ access_token: "a", token_type: "Bearer", id_token: await googleToken(GOOGLE_WEB, `g-${crypto.randomUUID()}`, `${rider.userId}@example.com`, nonce) });
    const clash = await raw(`/oauth/connect/callback/google?code=c&state=${second.destination.searchParams.get("state")}`, { headers: { cookie: second.cookies } });
    expect([clash.status, clash.text.includes("signs in another way")]).toEqual([400, true]);
    await db.delete(user).where(eq(user.id, rider.userId));
  });

  test("Apple on the web opens the account the app's Sign in with Apple made", async () => {
    const email = address();
    const sub = `a-${crypto.randomUUID()}`;
    const appNonce = "app-nonce-0123456789";
    const fromApp = await raw("/v1/auth/apple", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken: await appleToken(BUNDLE_ID, sub, email, appNonce), nonce: appNonce, givenName: "Apple", familyName: "Rider" }),
    });
    expect(fromApp.status).toBe(200);
    const appUserId = JSON.parse(fromApp.text).data.user.id as string;
    const sessionsBefore = await db.$count(schema.session, eq(schema.session.userId, appUserId));

    const { code, cookie, verifier } = await openConnectPage();
    const { destination, cookies } = await startSignIn("apple", code, cookie);
    expect(`${destination.origin}${destination.pathname}`).toBe("https://appleid.apple.com/auth/authorize");
    expect(destination.searchParams.get("client_id")).toBe(SERVICES_ID);
    expect(destination.searchParams.get("response_mode")).toBe("form_post");
    expect(destination.searchParams.get("response_type")).toBe("code");
    const callback = (flow: { cookies: string; destination: URL }) =>
      raw("/oauth/connect/callback/apple", {
        method: "POST",
        headers: formHeaders(flow.cookies, "https://appleid.apple.com"),
        body: new URLSearchParams({ state: flow.destination.searchParams.get("state") ?? "", code: "apple-code" }),
      });
    exchangedIdentity = undefined;
    expect((await callback({ destination, cookies })).status).toBe(400);
    for (const audience of [BUNDLE_ID, SERVICES_ID]) {
      const invalid = await startSignIn("apple", code, cookie);
      const nonce = audience === SERVICES_ID ? "wrong-nonce" : invalid.destination.searchParams.get("nonce") ?? "";
      exchangedIdentity = await appleToken(audience, sub, email, nonce);
      expect((await callback(invalid)).status).toBe(400);
    }
    expect(await db.$count(schema.appleToken, eq(schema.appleToken.userId, appUserId))).toBe(0);
    const again = await startSignIn("apple", code, cookie);
    exchangedIdentity = await appleToken(SERVICES_ID, sub, email, again.destination.searchParams.get("nonce") ?? "");
    const web = await callback(again);
    expect(web.status).toBe(200);
    expect(Object.fromEntries(appleExchanges.at(-1)!)).toMatchObject({
      client_id: SERVICES_ID,
      redirect_uri: origin + "/oauth/connect/callback/apple",
      grant_type: "authorization_code",
      code: "apple-code",
    });
    const [stored] = await db.select().from(schema.appleToken).where(eq(schema.appleToken.userId, appUserId));
    expect(stored?.clientId).toBe(SERVICES_ID);
    expect(stored?.refreshToken).not.toContain("apple-web-refresh");
    expect(web.text).toContain("Add spots, edits and videos as Apple Rider");
    // The sign-in's own session is gone; only the connection's is made, when the decision is claimed.
    expect(await db.$count(schema.session, eq(schema.session.userId, appUserId))).toBe(sessionsBefore);
    await allowAndFinish(web.text, code, cookie, verifier);
    expect(await consentOwner(appUserId)).toBe(1);
    const bearer: string = JSON.parse(fromApp.text).data.token;
    expect((await raw("/v1/me", { method: "DELETE", headers: { authorization: "Bearer " + bearer } })).status).toBe(200);
    expect(revocations).toHaveLength(1);
    expect(Object.fromEntries(revocations[0]!)).toMatchObject({ client_id: SERVICES_ID, token: "apple-web-refresh", token_type_hint: "refresh_token" });
    expect(await db.$count(schema.appleToken, eq(schema.appleToken.userId, appUserId))).toBe(0);
  });

  test("an emailed code signs in on the page; a wrong one asks again", async () => {
    const email = address();
    const { code, cookie, verifier } = await openConnectPage();
    const crossSite = await raw("/oauth/connect/email", { method: "POST", headers: formHeaders(cookie, "https://evil.example"), body: new URLSearchParams({ code, email }) });
    expect(crossSite.status).toBe(403);
    const sent = await raw("/oauth/connect/email", { method: "POST", headers: formHeaders(cookie), body: new URLSearchParams({ code, email: ` ${email.toUpperCase()} ` }) });
    expect(sent.status).toBe(200);
    expect(sent.text).toContain('name="otp"');
    const otp = /\b(\d{6})\b/.exec(mailbox.findLast((mail) => mail.to === email)?.text ?? "")?.[1] ?? "";
    const verify = (value: string) => raw("/oauth/connect/email/verify", { method: "POST", headers: formHeaders(cookie), body: new URLSearchParams({ code, email, otp: value }) });
    const wrong = await verify(otp === "000000" ? "111111" : "000000");
    expect([wrong.status, wrong.text.includes("wrong or has expired")]).toEqual([401, true]);
    const consent = await verify(otp);
    expect(consent.status).toBe(200);
    expect(consent.text).toContain(`Add spots, edits and videos as ${email}`);
    await allowAndFinish(consent.text, code, cookie, verifier);
    const [made] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
    expect(await consentOwner(made!.id)).toBe(1);
  });

  test("a banned account gets no consent form", async () => {
    const email = address();
    const { code, cookie } = await openConnectPage();
    await raw("/oauth/connect/email", { method: "POST", headers: formHeaders(cookie), body: new URLSearchParams({ code, email }) });
    const otp = /\b(\d{6})\b/.exec(mailbox.findLast((mail) => mail.to === email)?.text ?? "")?.[1] ?? "";
    const now = new Date();
    const userId = `e2e-${crypto.randomUUID()}`;
    await db.insert(user).values({ id: userId, name: "Banned", email, role: "user", banned: true, createdAt: now, updatedAt: now });
    await db.insert(schema.account).values({ id: crypto.randomUUID(), accountId: email, providerId: "email", userId, createdAt: now, updatedAt: now });
    const refused = await raw("/oauth/connect/email/verify", { method: "POST", headers: formHeaders(cookie), body: new URLSearchParams({ code, email, otp }) });
    expect([refused.status, refused.text.includes("connect agents"), refused.text.includes('name="grant"')]).toEqual([400, true, false]);
  });
});
