import type { ReviewerSettings } from "../lib/auth-settings.ts";

const encoder = new TextEncoder();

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
