import type { ReviewerSettings } from "../lib/auth-settings.ts";

const encoder = new TextEncoder();
const GRANT_TTL_MS = 5 * 60 * 1000;

const sha256 = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));

// Digests have a fixed length, so this loop takes the same time whichever byte differs.
function sameDigest(a: Uint8Array, b: Uint8Array): boolean {
  let difference = a.length ^ b.length;
  for (let index = 0; index < a.length; index += 1) difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return difference === 0;
}

/** Both fields are always compared, so a wrong email and a wrong password take the same time. */
export async function reviewerCredentialsMatch(settings: ReviewerSettings, email: string, password: string): Promise<boolean> {
  const [givenEmail, expectedEmail, givenPassword, expectedPassword] = await Promise.all([
    sha256(email.trim().toLowerCase()),
    sha256(settings.email),
    sha256(password),
    sha256(settings.password),
  ]);
  const emailMatches = sameDigest(givenEmail, expectedEmail);
  const passwordMatches = sameDigest(givenPassword, expectedPassword);
  return emailMatches && passwordMatches;
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const fromBase64url = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (character) => character.charCodeAt(0));

const grantKey = (secret: string) => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const grantMessage = (code: string, userId: string, expires: number) => encoder.encode(`reviewer-consent\n${code}\n${userId}\n${expires}`);

/**
 * Carries a checked password from the sign-in form to the consent form: signed for this connect code and account,
 * valid five minutes. The connect code's browser cookie is checked on both forms as well.
 */
export async function signConsentGrant(secret: string, code: string, userId: string, now = Date.now()): Promise<string> {
  const expires = now + GRANT_TTL_MS;
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await grantKey(secret), grantMessage(code, userId, expires)));
  return `${base64url(encoder.encode(userId))}.${expires}.${base64url(signature)}`;
}

/** The account the grant was signed for, if it's genuine, for this code and unexpired. */
export async function verifyConsentGrant(secret: string, code: string, grant: string, now = Date.now()): Promise<string | undefined> {
  const [encodedUser, expiresText, encodedSignature] = grant.split(".");
  if (!encodedUser || !expiresText || !encodedSignature || !/^\d+$/.test(expiresText)) return undefined;
  const expires = Number(expiresText);
  if (expires < now) return undefined;
  try {
    const userId = new TextDecoder().decode(fromBase64url(encodedUser));
    const valid = await crypto.subtle.verify("HMAC", await grantKey(secret), fromBase64url(encodedSignature), grantMessage(code, userId, expires));
    return valid ? userId : undefined;
  } catch {
    return undefined;
  }
}
