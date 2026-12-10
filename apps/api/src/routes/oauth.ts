import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { isAPIError } from "better-auth/api";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { CONNECT_ASSETS, connectPage, connectScript, connectStylesheet, messagePage, pageHeaders } from "../auth/connect-page.ts";
import { CONNECT_PAGE_PATH } from "../auth/oauth.ts";
import type { AppEnv } from "../env.ts";
import { parseAuthSettings } from "../lib/auth-settings.ts";
import { errorSummary } from "../lib/log.ts";
import { rateLimitByIp } from "../middleware/rate-limit.ts";
import { withAuth } from "../middleware/with-auth.ts";
import { withDatabase } from "../middleware/with-database.ts";
import {
  CONNECT_CODE_TTL_MS,
  claimConnect,
  connectRequest,
  connectionSessionAgent,
  displayConnectCode,
  normalizeConnectCode,
  startConnect,
} from "../services/connect.ts";

const WEB_ORIGIN = "https://openskatemap.app";
const STATUS_PATH = `${CONNECT_PAGE_PATH}/status`;
const browserCookie = (code: string) => `osm_connect_${code}`;

const flood = rateLimitByIp("ADDRESS_LIMITER");
const toAuth = (c: Context<AppEnv>) => c.var.auth.handler(c.req.raw);

const asset = (body: string, contentType: string) => () =>
  new Response(body, { headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" } });

function message(c: Context<AppEnv>, status: 400 | 404, title: string, text: string) {
  return c.html(messagePage(title, text), status, pageHeaders);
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
        code,
        displayCode: displayConnectCode(code),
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
  });
