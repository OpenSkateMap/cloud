import { createAuthorizationURL, validateAuthorizationCode } from "better-auth/oauth2";
import { z } from "zod";
import { err, ok, type Result } from "../lib/result.ts";
import { flowCodeVerifier, flowNonce, type WebProvider, type WebSignInFlow } from "./connect-grants.ts";
import type { AuthSettings } from "./create-auth.ts";
import { CONNECT_PAGE_PATH } from "./oauth.ts";

export const WEB_SIGN_IN_PATH = `${CONNECT_PAGE_PATH}/sign-in`;
export const webCallbackPath = (provider: WebProvider) => `${CONNECT_PAGE_PATH}/callback/${provider}`;
const callbackUrl = (settings: AuthSettings, provider: WebProvider) => `${settings.apiOrigin}${webCallbackPath(provider)}`;

export const webProviders = (settings: AuthSettings) => ({ apple: settings.appleServicesId !== undefined, google: settings.googleWebClient !== undefined });

/** Where the browser goes to sign in; undefined while the provider isn't configured. */
export async function webAuthorizationUrl(settings: AuthSettings, flow: WebSignInFlow): Promise<URL | undefined> {
  const nonce = await flowNonce(settings.secret, flow);
  if (flow.provider === "apple") {
    if (!settings.appleServicesId) return undefined;
    // Apple posts back across sites (`form_post` is required for name and email), so its answer can't rely on a Lax cookie.
    return createAuthorizationURL({
      id: "apple",
      options: { clientId: settings.appleServicesId },
      authorizationEndpoint: "https://appleid.apple.com/auth/authorize",
      redirectURI: callbackUrl(settings, "apple"),
      state: flow.state,
      nonce,
      scopes: ["name", "email"],
      responseType: "code id_token",
      responseMode: "form_post",
    });
  }
  if (!settings.googleWebClient) return undefined;
  return createAuthorizationURL({
    id: "google",
    options: { clientId: settings.googleWebClient.id },
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    redirectURI: callbackUrl(settings, "google"),
    state: flow.state,
    nonce,
    codeVerifier: await flowCodeVerifier(settings.secret, flow),
    scopes: ["openid", "email", "profile"],
    prompt: "select_account",
  });
}

/** Trades Google's code for its ID token over the back channel; the caller still verifies the token and its nonce. */
export async function googleIdToken(settings: AuthSettings, flow: WebSignInFlow, code: string): Promise<Result<string, "off" | "exchange">> {
  if (!settings.googleWebClient) return err("off");
  try {
    const tokens = await validateAuthorizationCode({
      code,
      codeVerifier: await flowCodeVerifier(settings.secret, flow),
      redirectURI: callbackUrl(settings, "google"),
      options: { clientId: settings.googleWebClient.id, clientSecret: settings.googleWebClient.secret },
      tokenEndpoint: "https://oauth2.googleapis.com/token",
    });
    return tokens.idToken ? ok(tokens.idToken) : err("exchange");
  } catch {
    return err("exchange");
  }
}

const AppleUser = z.object({ name: z.object({ firstName: z.string().max(100).optional(), lastName: z.string().max(100).optional() }).optional() });

/** Apple sends the name once, on the first authorization, as JSON in the `user` field. */
export function appleName(user: string): { firstName: string; lastName: string } | undefined {
  try {
    const name = AppleUser.parse(JSON.parse(user)).name;
    return name?.firstName || name?.lastName ? { firstName: name.firstName ?? "", lastName: name.lastName ?? "" } : undefined;
  } catch {
    return undefined;
  }
}
