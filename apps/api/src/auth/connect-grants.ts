const encoder = new TextEncoder();
const GRANT_TTL_MS = 5 * 60 * 1000;
export const WEB_SIGN_IN_TTL_MS = 10 * 60 * 1000;

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const fromBase64url = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (character) => character.charCodeAt(0));

const hmacKey = (secret: string) => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const hmac = async (secret: string, message: string) => new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(message)));

async function hmacMatches(secret: string, message: string, signature: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify("HMAC", await hmacKey(secret), fromBase64url(signature), encoder.encode(message));
  } catch {
    return false;
  }
}

const grantMessage = (code: string, userId: string, expires: number) => `connect-consent\n${code}\n${userId}\n${expires}`;

/**
 * Carries a proven sign-in (the reviewer's password, Apple, Google or an emailed code) to the consent form: signed for
 * this connect code and account, valid five minutes. The connect code's browser cookie is checked on both forms as well.
 */
export async function signConsentGrant(secret: string, code: string, userId: string, now = Date.now()): Promise<string> {
  const expires = now + GRANT_TTL_MS;
  return `${base64url(encoder.encode(userId))}.${expires}.${base64url(await hmac(secret, grantMessage(code, userId, expires)))}`;
}

/** The account the grant was signed for, if it's genuine, for this code and unexpired. */
export async function verifyConsentGrant(secret: string, code: string, grant: string, now = Date.now()): Promise<string | undefined> {
  const [encodedUser, expiresText, signature] = grant.split(".");
  if (!encodedUser || !expiresText || !signature || !/^\d+$/.test(expiresText)) return undefined;
  const expires = Number(expiresText);
  if (expires < now) return undefined;
  try {
    const userId = new TextDecoder().decode(fromBase64url(encodedUser));
    return (await hmacMatches(secret, grantMessage(code, userId, expires), signature)) ? userId : undefined;
  } catch {
    return undefined;
  }
}

export type WebProvider = "apple" | "google";

/** One browser's trip to Apple or Google for one connect code; `state` goes to the provider and must come back. */
export interface WebSignInFlow {
  readonly provider: WebProvider;
  readonly code: string;
  readonly state: string;
}

const flowMessage = (flow: WebSignInFlow, expires: number) => `connect-web-sign-in\n${flow.provider}\n${flow.code}\n${flow.state}\n${expires}`;

export function newWebSignInFlow(provider: WebProvider, code: string): WebSignInFlow {
  return { provider, code, state: base64url(crypto.getRandomValues(new Uint8Array(32))) };
}

/** The flow cookie's value: signed, so the callback trusts the code and provider it names without storing anything. */
export async function sealWebSignInFlow(secret: string, flow: WebSignInFlow, now = Date.now()): Promise<string> {
  const expires = now + WEB_SIGN_IN_TTL_MS;
  return [flow.provider, flow.code, flow.state, expires, base64url(await hmac(secret, flowMessage(flow, expires)))].join(".");
}

export async function openWebSignInFlow(secret: string, sealed: string, now = Date.now()): Promise<WebSignInFlow | undefined> {
  const [provider, code, state, expiresText, signature] = sealed.split(".");
  if ((provider !== "apple" && provider !== "google") || !code || !state || !signature || !/^\d+$/.test(expiresText ?? "")) return undefined;
  const expires = Number(expiresText);
  if (expires < now) return undefined;
  const flow = { provider, code, state } as const;
  return (await hmacMatches(secret, flowMessage(flow, expires), signature)) ? flow : undefined;
}

// Derived from the state, so the cookie carries one random value and nobody without the server secret can predict them.
export const flowNonce = async (secret: string, flow: WebSignInFlow) => base64url(await hmac(secret, `connect-web-nonce\n${flow.state}`));
export const flowCodeVerifier = async (secret: string, flow: WebSignInFlow) => base64url(await hmac(secret, `connect-web-pkce\n${flow.state}`));
