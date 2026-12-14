import { schema } from "@openskatemap/db";
import { isAPIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  newWebSignInFlow,
  openWebSignInFlow,
  sealWebSignInFlow,
  signConsentGrant,
  verifyConsentGrant,
  WEB_SIGN_IN_TTL_MS,
  flowNonce,
  type WebProvider,
} from "../auth/connect-grants.ts";
import {
  CONSENT_PATH,
  consentPage,
  decidedPage,
  EMAIL_PATH,
  EMAIL_VERIFY_PATH,
  emailCodePage,
  formPageHeaders,
  pageHeaders,
  REVIEWER_PATH,
  reviewerSignInPage,
} from "../auth/connect-page.ts";
import { exchangeAuthorizationCode, identityTokenAudience } from "../auth/apple-tokens.ts";
import { CONNECT_PAGE_PATH } from "../auth/oauth.ts";
import { reviewerCredentialsMatch } from "../auth/reviewer.ts";
import { appleName, callbackUrl, googleIdToken, WEB_SIGN_IN_PATH, webAuthorizationUrl, webCallbackPath } from "../auth/web-sign-in.ts";
import type { AppEnv } from "../env.ts";
import { parseAppleTokenSettings, parseAuthSettings, parseReviewerSettings } from "../lib/auth-settings.ts";
import { EmailSchema, mailFreshCode } from "../lib/sign-in-email.ts";
import { clientKey, rateLimitByIp } from "../middleware/rate-limit.ts";
import { currentUserOf } from "../middleware/require-user.ts";
import { withAuth } from "../middleware/with-auth.ts";
import { withDatabase } from "../middleware/with-database.ts";
import { cancelAppleAccountDeletion } from "../services/apple-account-events.ts";
import { storeAppleToken } from "../services/apple-tokens.ts";
import { connectRequest, decideConnect, holdsOpenCode, normalizeConnectCode } from "../services/connect.ts";
import { redeemCode } from "../services/email-codes.ts";
import { accountFor, emailIdentity, verifyIdToken } from "../services/sign-in-methods.ts";
import { testAccountByEmail } from "../services/test-accounts.ts";
import { browserCookie, connectPageFor, expired, message, statusUrl } from "./connect-shared.ts";

const FLOW_COOKIE = "osm_connect_sign_in";
const flood = rateLimitByIp("ADDRESS_LIMITER");
const smallForm = bodyLimit({ maxSize: 8 * 1024 });
const notVerified = (provider: string) => `${provider} couldn't confirm it's you. Try again, or choose another way.`;
const emailInUse = "This email belongs to an OpenSkateMap account that signs in another way. Use that way here.";

const isHttps = (c: Context<AppEnv>) => new URL(c.req.url).protocol === "https:";

/** Spends the address's sign-in budget: the page to answer when it's spent. */
async function overAuthBudget(c: Context<AppEnv>) {
  const address = clientKey(c.req.header("cf-connecting-ip") ?? "unknown");
  if ((await c.env.AUTH_LIMITER.limit({ key: `connect:${address}` })).success) return undefined;
  return message(c, 429, "Too many tries", "Wait a minute, then connect again from your agent.");
}

/** Our forms act only for the browser that opened this connect code, and only from this origin. */
async function connectForm(c: Context<AppEnv>) {
  const settings = parseAuthSettings(c.env);
  if (!settings) return { refused: message(c, 404, "Not available", "Allow this agent in the OpenSkateMap app.") } as const;
  const origin = c.req.header("origin");
  if (origin !== undefined && origin !== new URL(c.req.url).origin) return { refused: message(c, 403, "Not allowed", "Open this page from the connect page.") } as const;
  const form = await c.req.parseBody();
  const field = (name: string) => (typeof form[name] === "string" ? form[name] : "");
  const code = normalizeConnectCode(field("code"));
  const secret = getCookie(c, browserCookie(code));
  if (!secret || !(await holdsOpenCode(c.var.database.db, code, secret))) return { refused: expired(c) } as const;
  return { settings, code, field } as const;
}

/** A proven sign-in reaches the consent form, as approving in the app would show it, unless the account may not act. */
async function consentFor(c: Context<AppEnv>, code: string, userId: string) {
  const settings = parseAuthSettings(c.env);
  const { db } = c.var.database;
  const [row] = await db.select().from(schema.user).where(eq(schema.user.id, userId));
  const user = row && currentUserOf(row);
  if (!settings || !user || user.isErr()) return connectPageFor(c, code, "This account can't connect agents.");
  await cancelAppleAccountDeletion(db, userId);
  const request = await connectRequest(db, code);
  if (request.isErr()) return expired(c);
  const grant = await signConsentGrant(settings.secret, code, userId);
  const accountName = user.value.name || user.value.email;
  return c.html(consentPage({ code, grant, ...request.value, accountName }), 200, formPageHeaders);
}

/** Reads and spends the flow cookie; the state the provider echoed must be the one this browser was sent off with. */
async function returningFlow(c: Context<AppEnv>, provider: WebProvider, state: string) {
  const settings = parseAuthSettings(c.env);
  const sealed = getCookie(c, FLOW_COOKIE);
  deleteCookie(c, FLOW_COOKIE, { path: CONNECT_PAGE_PATH, secure: isHttps(c) });
  if (!settings || !sealed) return undefined;
  const flow = await openWebSignInFlow(settings.secret, sealed);
  return flow && flow.provider === provider && flow.state === state ? { settings, flow } : undefined;
}

const returned = (c: Context<AppEnv>) => message(c, 400, "This sign-in expired", "Go back to your agent and connect again.");

/**
 * Signing in on the connect page itself: Sign in with Apple, Google, an emailed code, or the reviewer's password. Each ends
 * on the consent form, whose Allow decides the code exactly as approving in the app does; the connect script then claims it.
 */
export const connectSignIn = new Hono<AppEnv>()
  .use(`${WEB_SIGN_IN_PATH}/*`, flood, withDatabase)
  .use(webCallbackPath("google"), flood, withDatabase, withAuth)
  .use(webCallbackPath("apple"), flood, smallForm, withDatabase, withAuth)
  .use(EMAIL_PATH, flood, smallForm, withDatabase)
  .use(EMAIL_VERIFY_PATH, flood, smallForm, withDatabase)
  .use(CONSENT_PATH, flood, smallForm, withDatabase)
  .use(REVIEWER_PATH, flood, smallForm, withDatabase)
  .get(`${WEB_SIGN_IN_PATH}/:provider{apple|google}`, async (c) => {
    const provider = c.req.param("provider") === "apple" ? "apple" : "google";
    const settings = parseAuthSettings(c.env);
    const code = normalizeConnectCode(c.req.query("code") ?? "");
    const secret = getCookie(c, browserCookie(code));
    if (!settings || !secret || !(await holdsOpenCode(c.var.database.db, code, secret))) return expired(c);
    const flow = newWebSignInFlow(provider, code);
    const destination = await webAuthorizationUrl(settings, flow);
    if (!destination) return message(c, 404, "Not available", "Choose another way to sign in.");
    // Apple answers with a cross-site POST, which carries only a `SameSite=None` cookie.
    setCookie(c, FLOW_COOKIE, await sealWebSignInFlow(settings.secret, flow), {
      path: CONNECT_PAGE_PATH,
      httpOnly: true,
      secure: isHttps(c),
      sameSite: isHttps(c) ? "None" : "Lax",
      maxAge: WEB_SIGN_IN_TTL_MS / 1000,
    });
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(destination.toString(), 302);
  })
  .get(webCallbackPath("google"), async (c) => {
    const back = await returningFlow(c, "google", c.req.query("state") ?? "");
    if (!back) return returned(c);
    const { settings, flow } = back;
    const authorizationCode = c.req.query("code");
    if (!authorizationCode) return connectPageFor(c, flow.code, "Google sign-in was cancelled.");
    const idToken = await googleIdToken(settings, flow, authorizationCode);
    if (idToken.isErr()) {
      console.warn("Google web sign-in failed", { reason: idToken.error });
      return connectPageFor(c, flow.code, notVerified("Google"));
    }
    const identity = await verifyIdToken(c.var.auth, "google", idToken.value, await flowNonce(settings.secret, flow));
    if (identity.isErr()) return connectPageFor(c, flow.code, notVerified("Google"));
    const userId = await accountFor(c.var.database.db, identity.value);
    if (userId.isErr()) return connectPageFor(c, flow.code, userId.error.code === "email_in_use" ? emailInUse : notVerified("Google"));
    return consentFor(c, flow.code, userId.value);
  })
  .post(webCallbackPath("apple"), async (c) => {
    const form = await c.req.parseBody();
    const field = (name: string) => (typeof form[name] === "string" ? form[name] : "");
    const back = await returningFlow(c, "apple", field("state"));
    if (!back) return returned(c);
    const { settings, flow } = back;
    const code = field("code");
    if (!code) return connectPageFor(c, flow.code, "Apple sign-in was cancelled.");
    const apple = parseAppleTokenSettings(c.env);
    const clientId = settings.appleServicesId;
    if (!apple || !clientId) return returned(c);
    // Bind the identity and the revocation token to the same single-use code.
    const tokens = await exchangeAuthorizationCode(apple.key, clientId, code, fetch, callbackUrl(settings, "apple"));
    if (tokens.isErr()) {
      console.warn("Apple web code exchange failed", { reason: tokens.error });
      return connectPageFor(c, flow.code, notVerified("Apple"));
    }
    const idToken = tokens.value.id_token;
    if (!idToken || identityTokenAudience(idToken) !== clientId) return connectPageFor(c, flow.code, notVerified("Apple"));
    const name = appleName(field("user"));
    let signedIn;
    try {
      // The app's own Sign in with Apple path, so the web finds or makes the same account by the same rules.
      signedIn = await c.var.auth.api.signInSocial({
        body: { provider: "apple", idToken: { token: idToken, nonce: await flowNonce(settings.secret, flow), ...(name && { user: { name } }) } },
        headers: new Headers({ "user-agent": c.req.header("user-agent") ?? "", "cf-connecting-ip": c.req.header("cf-connecting-ip") ?? "" }),
      });
    } catch (error) {
      if (!isAPIError(error) || error.statusCode >= 500) throw error;
      const linked = error.body?.code === "OAUTH_LINK_ERROR";
      console.warn("Apple web sign-in refused", { linked });
      return connectPageFor(c, flow.code, linked ? emailInUse : notVerified("Apple"));
    }
    if (!("token" in signedIn) || !signedIn.token) return connectPageFor(c, flow.code, notVerified("Apple"));
    // Only the account is needed; the connection gets its own session when the decision is claimed.
    await (await c.var.auth.$context).internalAdapter.deleteSession(signedIn.token);
    await storeAppleToken(c.var.database.db, apple, signedIn.user.id, clientId, tokens.value.refresh_token);
    return consentFor(c, flow.code, signedIn.user.id);
  })
  .post(EMAIL_PATH, withAuth, async (c) => {
    const form = await connectForm(c);
    if ("refused" in form) return form.refused;
    const limited = await overAuthBudget(c);
    if (limited) return limited;
    const email = EmailSchema.safeParse(form.field("email"));
    if (!email.success) return connectPageFor(c, form.code, "Enter a valid email address.");
    const mailed = await mailFreshCode(c, { kind: "sign-in" }, email.data);
    if (mailed.isErr() && mailed.error.code !== "rate_limited") return connectPageFor(c, form.code, "We couldn't send the code right now. Try again in a minute.");
    // A resend within 30 s keeps the code already on its way.
    return c.html(emailCodePage({ code: form.code, email: email.data, failed: false }), 200, formPageHeaders);
  })
  .post(EMAIL_VERIFY_PATH, withAuth, async (c) => {
    const form = await connectForm(c);
    if ("refused" in form) return form.refused;
    const limited = await overAuthBudget(c);
    if (limited) return limited;
    const email = EmailSchema.safeParse(form.field("email"));
    if (!email.success) return connectPageFor(c, form.code, "Enter a valid email address.");
    const { db } = c.var.database;
    const otp = form.field("otp").trim();
    if (!/^\d{6}$/.test(otp) || !(await redeemCode(db, form.settings.secret, { kind: "sign-in" }, email.data, otp))) {
      return c.html(emailCodePage({ code: form.code, email: email.data, failed: true }), 401, formPageHeaders);
    }
    const userId = await accountFor(db, emailIdentity(email.data));
    if (userId.isErr()) return connectPageFor(c, form.code, userId.error.code === "email_in_use" ? emailInUse : "That email can't sign in here.");
    return consentFor(c, form.code, userId.value);
  })
  .post(CONSENT_PATH, async (c) => {
    const form = await connectForm(c);
    if ("refused" in form) return form.refused;
    const { settings, code, field } = form;
    const { db } = c.var.database;
    const userId = await verifyConsentGrant(settings.secret, code, field("grant"));
    const request = await connectRequest(db, code);
    if (!userId || request.isErr()) return expired(c);
    const decision = field("decision") === "allow" ? "approved" : "denied";
    const decided = await decideConnect(db, code, userId, decision);
    if (decided.isErr()) return expired(c);
    console.log("Browser connect decided", { decision });
    return c.html(decidedPage(request.value.clientName, statusUrl(code)), 200, pageHeaders);
  })
  .get(REVIEWER_PATH, async (c) => {
    if (!parseReviewerSettings(c.env)) return message(c, 404, "Not available", "Allow this agent in the OpenSkateMap app.");
    const code = normalizeConnectCode(c.req.query("code") ?? "");
    const secret = getCookie(c, browserCookie(code));
    if (!secret || !(await holdsOpenCode(c.var.database.db, code, secret))) return expired(c);
    return c.html(reviewerSignInPage({ code, failed: false }), 200, formPageHeaders);
  })
  .post(REVIEWER_PATH, async (c) => {
    const reviewer = parseReviewerSettings(c.env);
    if (!reviewer) return message(c, 404, "Not available", "Allow this agent in the OpenSkateMap app.");
    const form = await connectForm(c);
    if ("refused" in form) return form.refused;
    const { code, field } = form;
    const limited = await overAuthBudget(c);
    if (limited) return limited;
    const matches = await reviewerCredentialsMatch(reviewer, field("email"), field("password"));
    // Only a test account answers to a password, so a misconfigured email can never open someone's real account.
    const account = matches ? await testAccountByEmail(c.var.database.db, reviewer.email) : undefined;
    if (!account) {
      console.warn("Reviewer sign-in refused");
      return c.html(reviewerSignInPage({ code, email: field("email"), failed: true }), 401, formPageHeaders);
    }
    return consentFor(c, code, account.id);
  });
