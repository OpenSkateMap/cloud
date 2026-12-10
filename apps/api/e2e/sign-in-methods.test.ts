import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDatabase, schema } from "@openskatemap/db";
import { and, eq, inArray, like } from "drizzle-orm";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { call, createRider, e2eUrl } from "./support.ts";

const GOOGLE_CLIENT = "e2e-ios.apps.googleusercontent.com";
const google = await generateKeyPair("RS256");
const googleJwk = { ...(await exportJWK(google.publicKey)), kid: "e2e-google", alg: "RS256", use: "sig" };

const googleToken = (sub: string, email: string, { aud = GOOGLE_CLIENT, nonce }: { aud?: string; nonce?: string } = {}) =>
  new SignJWT({ email, email_verified: true, name: "Google Rider", ...(nonce && { nonce }) })
    .setProtectedHeader({ alg: "RS256", kid: "e2e-google" })
    .setIssuer("https://accounts.google.com")
    .setAudience(aud)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(google.privateKey);

const mailbox: { to: string; text: string }[] = [];
const signInBindings = {
  GOOGLE_CLIENT_IDS: `${GOOGLE_CLIENT},e2e-web.apps.googleusercontent.com`,
  SIGN_IN_CODE_DELIVERY: "email",
  EMAIL: {
    async send(message: { to: string; text: string }) {
      mailbox.push(message);
      return { messageId: "e2e" };
    },
  },
};

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => call(path, json(body, headers), signInBindings);
const codeFor = (email: string) => {
  const mail = mailbox.findLast((message) => message.to === email);
  return /\b(\d{6})\b/.exec(mail?.text ?? "")?.[1] ?? "";
};
const address = () => `signin-${crypto.randomUUID()}@example.com`;

describe.skipIf(!e2eUrl)("sign-in methods (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      return url === "https://www.googleapis.com/oauth2/v3/certs" ? Response.json({ keys: [googleJwk] }) : realFetch(input, init);
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  afterAll(async () => {
    const { db, close } = await database!;
    await db.delete(schema.user).where(like(schema.user.email, "signin-%@example.com"));
    await db.delete(schema.verification).where(like(schema.verification.identifier, "email-code:%@example.com"));
    await close();
  });

  test("a Google sign-in makes an account once, then opens it", async () => {
    const email = address();
    const sub = `g-${crypto.randomUUID()}`;
    const first = await post("/v1/auth/google", { idToken: await googleToken(sub, email, { nonce: "nonce-of-16-chars-or-more" }), nonce: "nonce-of-16-chars-or-more" });
    expect(first.status).toBe(200);
    expect(first.body.data?.user).toMatchObject({ email, name: "Google Rider", signInMethods: [{ provider: "google", email }] });
    const again = await post("/v1/auth/google", { idToken: await googleToken(sub, email) });
    expect((again.body.data?.user as { id: string }).id).toBe((first.body.data?.user as { id: string }).id);
    const me = await call("/v1/me", { headers: { authorization: `Bearer ${String(again.body.data?.token)}` } });
    expect(me.body.data?.signInMethods).toEqual([{ provider: "google", email }]);
  });

  test("a Google token for another app, or with the wrong nonce, is refused", async () => {
    const wrongApp = await post("/v1/auth/google", { idToken: await googleToken("g-x", address(), { aud: "someone-else.apps.googleusercontent.com" }) });
    expect([wrongApp.status, wrongApp.body.error?.code]).toEqual([401, "auth_required"]);
    const wrongNonce = await post("/v1/auth/google", { idToken: await googleToken("g-y", address(), { nonce: "a-different-nonce-value" }), nonce: "nonce-of-16-chars-or-more" });
    expect([wrongNonce.status, wrongNonce.body.error?.code]).toEqual([401, "auth_required"]);
  });

  test("a Google email that belongs to an account signing in another way is never attached to it", async () => {
    const { db } = await database!;
    const rider = await createRider(db);
    const email = `${rider.userId}@example.com`;
    const answer = await post("/v1/auth/google", { idToken: await googleToken(`g-${crypto.randomUUID()}`, email) });
    expect([answer.status, answer.body.error?.code]).toEqual([409, "email_in_use"]);
    expect(await db.select().from(schema.account).where(eq(schema.account.userId, rider.userId))).toEqual([]);
    await db.delete(schema.user).where(eq(schema.user.id, rider.userId));
  });

  test("an emailed code signs up, works once, and a resend waits", async () => {
    const email = address();
    expect((await post("/v1/auth/email/code", { email: `  ${email.toUpperCase()} ` })).status).toBe(204);
    const code = codeFor(email);
    expect(code).toMatch(/^\d{6}$/);
    const resend = await post("/v1/auth/email/code", { email });
    expect([resend.status, resend.body.error?.code]).toEqual([429, "rate_limited"]);
    const wrong = await post("/v1/auth/email", { email, code: code === "000000" ? "111111" : "000000" });
    expect([wrong.status, wrong.body.error?.code]).toEqual([422, "invalid_code"]);
    const signedIn = await post("/v1/auth/email", { email, code });
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data?.user).toMatchObject({ email, signInMethods: [{ provider: "email", email }] });
    const reused = await post("/v1/auth/email", { email, code });
    expect([reused.status, reused.body.error?.code]).toEqual([422, "invalid_code"]);
  });

  test("five wrong tries spend a code", async () => {
    const email = address();
    await post("/v1/auth/email/code", { email });
    const code = codeFor(email);
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    for (let attempt = 0; attempt < 5; attempt++) await post("/v1/auth/email", { email, code: wrong });
    expect((await post("/v1/auth/email", { email, code })).body.error?.code).toBe("invalid_code");
  });

  test("an Apple account whose address matches can't be taken over by email", async () => {
    const { db } = await database!;
    const rider = await createRider(db);
    const email = `${rider.userId}@example.com`;
    await db.insert(schema.account).values({ id: `a-${rider.userId}`, accountId: `000${crypto.randomUUID()}.0219`, providerId: "apple", userId: rider.userId, createdAt: new Date(), updatedAt: new Date() });
    await post("/v1/auth/email/code", { email });
    const answer = await post("/v1/auth/email", { email, code: codeFor(email) });
    expect([answer.status, answer.body.error?.code]).toEqual([409, "email_in_use"]);
    await db.delete(schema.user).where(eq(schema.user.id, rider.userId));
  });

  test("linking, signing in by a linked method, refusing another owner and keeping the last method", async () => {
    const { db } = await database!;
    const [rider, other] = [await createRider(db), await createRider(db)];
    const email = address();
    expect((await post("/v1/me/sign-in-methods/email/code", { email }, rider.bearer)).status).toBe(204);
    const linked = await post("/v1/me/sign-in-methods/email", { email, code: codeFor(email) }, rider.bearer);
    expect(linked.body.data).toEqual({ signInMethods: [{ provider: "email", email }] });

    await post("/v1/auth/email/code", { email });
    const viaEmail = await post("/v1/auth/email", { email, code: codeFor(email) });
    expect((viaEmail.body.data?.user as { id: string }).id).toBe(rider.userId);

    await post("/v1/me/sign-in-methods/email/code", { email }, other.bearer);
    const stolen = await post("/v1/me/sign-in-methods/email", { email, code: codeFor(email) }, other.bearer);
    expect([stolen.status, stolen.body.error?.code]).toEqual([409, "already_linked_elsewhere"]);

    const googleEmail = address();
    const sub = `g-${crypto.randomUUID()}`;
    const withGoogle = await post("/v1/me/sign-in-methods/google", { idToken: await googleToken(sub, googleEmail) }, rider.bearer);
    expect(withGoogle.body.data).toEqual({ signInMethods: [{ provider: "email", email }, { provider: "google", email: googleEmail }] });
    const googleElsewhere = await post("/v1/me/sign-in-methods/google", { idToken: await googleToken(sub, googleEmail) }, other.bearer);
    expect([googleElsewhere.status, googleElsewhere.body.error?.code]).toEqual([409, "already_linked_elsewhere"]);
    const badToken = await post("/v1/me/sign-in-methods/google", { idToken: "not-a-jwt" }, rider.bearer);
    expect([badToken.status, badToken.body.error?.code]).toEqual([422, "validation_failed"]);

    const withoutEmail = await call("/v1/me/sign-in-methods/email", { method: "DELETE", headers: rider.bearer });
    expect(withoutEmail.body.data).toEqual({ signInMethods: [{ provider: "google", email: googleEmail }] });
    const last = await call("/v1/me/sign-in-methods/google", { method: "DELETE", headers: rider.bearer });
    expect([last.status, last.body.error?.code]).toEqual([409, "last_method"]);
    expect(await db.select({ providerId: schema.account.providerId }).from(schema.account).where(and(eq(schema.account.userId, rider.userId)))).toEqual([{ providerId: "google" }]);

    await db.delete(schema.user).where(inArray(schema.user.id, [rider.userId, other.userId]));
  });
});
