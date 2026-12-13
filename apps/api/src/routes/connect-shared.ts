import type { Context } from "hono";
import { connectPage, formPageHeaders, messagePage, pageHeaders, REVIEWER_PATH } from "../auth/connect-page.ts";
import { CONNECT_PAGE_PATH } from "../auth/oauth.ts";
import { WEB_SIGN_IN_PATH, webProviders } from "../auth/web-sign-in.ts";
import type { AppEnv } from "../env.ts";
import { parseAuthSettings, parseReviewerSettings } from "../lib/auth-settings.ts";
import { connectRequest } from "../services/connect.ts";

const WEB_ORIGIN = "https://openskatemap.app";
export const STATUS_PATH = `${CONNECT_PAGE_PATH}/status`;
export const browserCookie = (code: string) => `osm_connect_${code}`;
export const statusUrl = (code: string) => `${STATUS_PATH}?code=${code}`;

export function message(c: Context<AppEnv>, status: 400 | 403 | 404 | 429, title: string, text: string) {
  return c.html(messagePage(title, text), status, pageHeaders);
}

export const expired = (c: Context<AppEnv>) => message(c, 404, "This link expired", "Go back to your agent and connect again.");

/** The connect page for a code that's still open; `error` says why the last browser sign-in didn't go through. */
export async function connectPageFor(c: Context<AppEnv>, code: string, error?: string) {
  const request = await connectRequest(c.var.database.db, code);
  if (request.isErr()) return expired(c);
  const settings = parseAuthSettings(c.env);
  return c.html(
    connectPage({
      code,
      clientName: request.value.clientName,
      clientHost: request.value.clientHost,
      redirectHost: request.value.redirectHost,
      reviewerLink: parseReviewerSettings(c.env) ? `${REVIEWER_PATH}?code=${code}` : undefined,
      webLink: `${WEB_ORIGIN}/connect/${code}`,
      appLink: `openskatemap://connect/${code}`,
      statusUrl: statusUrl(code),
      webSignIn: settings ? webProviders(settings) : { apple: false, google: false },
      signInLink: (provider) => `${WEB_SIGN_IN_PATH}/${provider}?code=${code}`,
      error,
    }),
    error === undefined ? 200 : 400,
    formPageHeaders,
  );
}
