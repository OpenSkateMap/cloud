import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { isAPIError } from "better-auth/api";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import {
  CONNECT_ASSETS,
  connectPage,
  connectScript,
  connectStylesheet,
  formPageHeaders,
  messagePage,
  pageHeaders,
  REVIEWER_CONSENT_PATH,
  REVIEWER_PATH,
  reviewerConsentPage,
  reviewerDecidedPage,
  reviewerSignInPage,
} from "../auth/connect-page.ts";
import { CONNECT_PAGE_PATH } from "../auth/oauth.ts";
import { reviewerCredentialsMatch, signConsentGrant, verifyConsentGrant } from "../auth/reviewer.ts";
import type { AppEnv } from "../env.ts";
import { parseAuthSettings, parseReviewerSettings } from "../lib/auth-settings.ts";
import { errorSummary } from "../lib/log.ts";
import { clientKey, rateLimitByIp } from "../middleware/rate-limit.ts";
import { withAuth } from "../middleware/with-auth.ts";
import { withDatabase } from "../middleware/with-database.ts";
import {
  CONNECT_CODE_TTL_MS,
  claimConnect,
  connectRequest,
  connectionSessionAgent,
  decideConnect,
  holdsOpenCode,
  normalizeConnectCode,
  startConnect,
} from "../services/connect.ts";
import { testAccountByEmail } from "../services/test-accounts.ts";

const WEB_ORIGIN = "https://openskatemap.app";
const STATUS_PATH = `${CONNECT_PAGE_PATH}/status`;
const browserCookie = (code: string) => `osm_connect_${code}`;

const flood = rateLimitByIp("ADDRESS_LIMITER");
const toAuth = (c: Context<AppEnv>) => c.var.auth.handler(c.req.raw);

const asset = (body: string, contentType: string) => () =>
  new Response(body, { headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" } });

function message(c: Context<AppEnv>, status: 400 | 403 | 404 | 429, title: string, text: string) {
  return c.html(messagePage(title, text), status, pageHeaders);
}

const expired = (c: Context<AppEnv>) => message(c, 404, "This link expired", "Go back to your agent and connect again.");

/** The reviewer's forms act only for the browser that opened this connect code, and only from this origin. */
async function reviewerForm(c: Context<AppEnv>) {
  const reviewer = parseReviewerSettings(c.env);
  const settings = parseAuthSettings(c.env);
  if (!reviewer || !settings) return { refused: message(c, 404, "Not available", "Allow this agent in the OpenSkateMap app.") } as const;
  const origin = c.req.header("origin");
  if (origin !== undefined && origin !== new URL(c.req.url).origin) return { refused: message(c, 403, "Not allowed", "Open this page from the connect page.") } as const;
  const form = await c.req.parseBody();
  const field = (name: string) => (typeof form[name] === "string" ? form[name] : "");
  const code = normalizeConnectCode(field("code"));
  const secret = getCookie(c, browserCookie(code));
  if (!secret || !(await holdsOpenCode(c.var.database.db, code, secret))) return { refused: expired(c) } as const;
  return { reviewer, settings, code, field } as const;
}

/**
 * The OAuth authorization server's HTTP face: discovery, Better Auth's authorize, token, revoke, introspect and JWKS
 * endpoints, and the login page, where a phone already signed in to the app approves the request.
 * Every other Better Auth route stays unmounted.
 */
export const oauth = new Hono<AppEnv>()
  .get(CONNECT_ASSETS.stylesheet, asset(connectStylesheet, "text/css; charset=utf-8"))
  .get(CONNECT_ASSETS.script, asset(connectScript, "text/javascript; charset=utf-8"))
  .use("/.well-known/*", flood, withDatabase, withAuth)
  .use("/api/auth/*", flood, withDatabase, withAuth)
  .use(`${CONNECT_PAGE_PATH}`, flood, withDatabase, withAuth)
  .use(`${STATUS_PATH}`, flood, withDatabase, withAuth)
  .use(REVIEWER_PATH, flood, bodyLimit({ maxSize: 8 * 1024 }), withDatabase)
  .use(REVIEWER_CONSENT_PATH, flood, bodyLimit({ maxSize: 8 * 1024 }), withDatabase)
  .on(["GET", "HEAD"], ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], toAuth)
  .on(["GET", "HEAD"], ["/.well-known/oauth-authorization-server/api/auth", "/api/auth/.well-known/oauth-authorization-server"], toAuth)
  // Some clients look only at the root; this issuer has a path, so the metadata lives under it.
  .on(["GET", "HEAD"], "/.well-known/oauth-authorization-server", (c) =>
    c.var.auth.handler(new Request(new URL("/.well-known/oauth-authorization-server/api/auth", c.req.url), c.req.raw)),
  )
  .get("/api/auth/oauth2/authorize", toAuth)
  .post("/api/auth/oauth2/token", toAuth)
  .post("/api/auth/oauth2/revoke", toAuth)
  .post("/api/auth/oauth2/introspect", toAuth)
  .get("/api/auth/jwks", toAuth)
  // Better Auth's own error page inlines its styles; ours keeps the strict policy.
  .get("/api/auth/error", (c) => {
    const reason = c.req.query("error_description") ?? c.req.query("error") ?? "The request was not valid";
    return message(c, 400, "This connection can't start", `${reason}. Go back to your agent and connect again.`);
  })
  .get(CONNECT_PAGE_PATH, async (c) => {
    const settings = parseAuthSettings(c.env);
    const oauthQuery = new URL(c.req.url).search.slice(1);
    if (!settings || !(await verifyOAuthQueryParams(oauthQuery, settings.secret))) {
      return message(c, 400, "This link expired", "Go back to your agent and connect again.");
    }
    const query = new URLSearchParams(oauthQuery);
    const clientId = query.get("client_id") ?? "";
    const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
    const expiresAt = new Date(Math.min(Date.now() + CONNECT_CODE_TTL_MS, Number(query.get("exp")) * 1000));
    const { db } = c.var.database;
    const { code, browserSecret } = await startConnect(db, { oauthQuery, clientId, scopes, expiresAt });
    const request = await connectRequest(db, code);
    if (request.isErr()) return message(c, 404, "This agent isn't known", "Go back to your agent and connect again.");
    setCookie(c, browserCookie(code), browserSecret, {
      path: CONNECT_PAGE_PATH,
      httpOnly: true,
      secure: new URL(c.req.url).protocol === "https:",
      sameSite: "Lax",
      expires: expiresAt,
    });
    return c.html(
      connectPage({
        clientName: request.value.clientName,
        clientHost: request.value.clientHost,
        redirectHost: request.value.redirectHost,
        reviewerLink: parseReviewerSettings(c.env) ? `${REVIEWER_PATH}?code=${code}` : undefined,
        webLink: `${WEB_ORIGIN}/connect/${code}`,
        appLink: `openskatemap://connect/${code}`,
        statusUrl: `${STATUS_PATH}?code=${code}`,
      }),
      200,
      pageHeaders,
    );
  })
  .get(STATUS_PATH, async (c) => {
    const code = normalizeConnectCode(c.req.query("code") ?? "");
    const secret = getCookie(c, browserCookie(code));
    const noStore = { "Cache-Control": "no-store" };
    if (!secret) return c.json({ state: "expired" }, 200, noStore);
    const claim = await claimConnect(c.var.database.db, code, secret);
    if (claim.state === "pending") return c.json({ state: "pending" }, 200, noStore);
    if (claim.state === "gone") return c.json({ state: "expired" }, 200, noStore);
    const approved = claim.decision === "approved";
    const authContext = await c.var.auth.$context;
    // The connection's own session: Better Auth issues codes for a session, and its token never leaves this Worker.
    const connection = await authContext.internalAdapter.createSession(claim.userId, false, { userAgent: connectionSessionAgent(claim.clientId) });
    let keepSession = false;
    try {
      const answer = await c.var.auth.api.oauth2Consent({
        body: { accept: approved, oauth_query: claim.oauthQuery },
        headers: new Headers({ authorization: `Bearer ${connection.token}` }),
      });
      keepSession = approved;
      return c.json({ state: claim.decision, redirect: answer.url }, 200, noStore);
    } catch (error) {
      if (!isAPIError(error)) throw error;
      console.error("OAuth consent failed", errorSummary(error));
      return c.json({ state: "failed" }, 200, noStore);
    } finally {
      if (!keepSession) await authContext.internalAdapter.deleteSession(connection.token);
    }
  })
  .get(REVIEWER_PATH, async (c) => {
    if (!parseReviewerSettings(c.env)) return message(c, 404, "Not available", "Allow this agent in the OpenSkateMap app.");
    const code = normalizeConnectCode(c.req.query("code") ?? "");
    const secret = getCookie(c, browserCookie(code));
    if (!secret || !(await holdsOpenCode(c.var.database.db, code, secret))) return expired(c);
    return c.html(reviewerSignInPage({ code, failed: false }), 200, formPageHeaders);
  })
  .post(REVIEWER_PATH, async (c) => {
    const form = await reviewerForm(c);
    if ("refused" in form) return form.refused;
    const { reviewer, settings, code, field } = form;
    const address = clientKey(c.req.header("cf-connecting-ip") ?? "unknown");
    if (!(await c.env.AUTH_LIMITER.limit({ key: `reviewer:${address}` })).success) {
      return message(c, 429, "Too many tries", "Wait a minute, then connect again from your agent.");
    }
    const { db } = c.var.database;
    const matches = await reviewerCredentialsMatch(reviewer, field("email"), field("password"));
    // Only a test account answers to a password, so a misconfigured email can never open someone's real account.
    const account = matches ? await testAccountByEmail(db, reviewer.email) : undefined;
    if (!account) {
      console.warn("Reviewer sign-in refused");
      return c.html(reviewerSignInPage({ code, email: field("email"), failed: true }), 401, formPageHeaders);
    }
    const request = await connectRequest(db, code);
    if (request.isErr()) return expired(c);
    const grant = await signConsentGrant(settings.secret, code, account.id);
    return c.html(reviewerConsentPage({ code, grant, ...request.value, accountName: account.name }), 200, formPageHeaders);
  })
  .post(REVIEWER_CONSENT_PATH, async (c) => {
    const form = await reviewerForm(c);
    if ("refused" in form) return form.refused;
    const { settings, code, field } = form;
    const { db } = c.var.database;
    const userId = await verifyConsentGrant(settings.secret, code, field("grant"));
    const request = await connectRequest(db, code);
    if (!userId || request.isErr()) return expired(c);
    const decision = field("decision") === "allow" ? "approved" : "denied";
    const decided = await decideConnect(db, code, userId, decision);
    if (decided.isErr()) return expired(c);
    console.log("Reviewer connect decided", { decision });
    return c.html(reviewerDecidedPage(request.value.clientName, `${STATUS_PATH}?code=${code}`), 200, pageHeaders);
  });
