import { z } from "zod";
import type { AppleSigningKey } from "../auth/apple-tokens.ts";
import type { AuthSettings } from "../auth/create-auth.ts";

const bundleId = z.string().regex(/^[A-Za-z0-9.-]+$/);

const commaList = (item: z.ZodString) =>
  z
    .string()
    .transform((value) => value.split(",").map((id) => id.trim()))
    .pipe(z.tuple([item], item));

const AuthEnvSchema = z.object({
  API_ORIGIN: z.url(),
  BETTER_AUTH_SECRET: z.string().min(32),
  APPLE_BUNDLE_IDS: commaList(bundleId),
  // Optional, so a missing value turns off Google sign-in rather than every route.
  GOOGLE_CLIENT_IDS: commaList(z.string().regex(/^[\w.-]+$/)).optional().catch(undefined),
  // Web sign-in on the connect page; each provider is off until its values are set.
  APPLE_WEB_SERVICES_ID: bundleId.optional().catch(undefined),
  GOOGLE_WEB_CLIENT_ID: z.string().regex(/^[\w.-]+$/).optional().catch(undefined),
  GOOGLE_WEB_CLIENT_SECRET: z.string().min(1).optional().catch(undefined),
});

export function parseAuthSettings(env: unknown): AuthSettings | undefined {
  const parsed = AuthEnvSchema.safeParse(env);
  if (!parsed.success) return undefined;
  return {
    apiOrigin: parsed.data.API_ORIGIN,
    secret: parsed.data.BETTER_AUTH_SECRET,
    appleBundleIds: parsed.data.APPLE_BUNDLE_IDS,
    googleClientIds: parsed.data.GOOGLE_CLIENT_IDS,
    appleServicesId: parsed.data.APPLE_WEB_SERVICES_ID && parseAppleTokenSettings(env) ? parsed.data.APPLE_WEB_SERVICES_ID : undefined,
    googleWebClient:
      parsed.data.GOOGLE_WEB_CLIENT_ID && parsed.data.GOOGLE_WEB_CLIENT_SECRET
        ? { id: parsed.data.GOOGLE_WEB_CLIENT_ID, secret: parsed.data.GOOGLE_WEB_CLIENT_SECRET }
        : undefined,
  };
}

export interface AppleTokenSettings {
  readonly key: AppleSigningKey;
  readonly secret: string;
  readonly bundleIds: readonly string[];
}

const appleId = z.string().regex(/^[A-Z0-9]{10}$/);
const AppleTokenEnvSchema = z.object({
  APPLE_TEAM_ID: appleId,
  APPLE_SIGN_IN_KEY_ID: appleId,
  APPLE_SIGN_IN_KEY: z.base64().min(100),
  BETTER_AUTH_SECRET: z.string().min(32),
  APPLE_BUNDLE_IDS: AuthEnvSchema.shape.APPLE_BUNDLE_IDS,
});

export function parseAppleTokenSettings(env: unknown): AppleTokenSettings | undefined {
  const parsed = AppleTokenEnvSchema.safeParse(env);
  if (!parsed.success) return undefined;
  return {
    key: { teamId: parsed.data.APPLE_TEAM_ID, keyId: parsed.data.APPLE_SIGN_IN_KEY_ID, privateKey: parsed.data.APPLE_SIGN_IN_KEY },
    secret: parsed.data.BETTER_AUTH_SECRET,
    bundleIds: parsed.data.APPLE_BUNDLE_IDS,
  };
}

export interface ReviewerSettings {
  readonly email: string;
  readonly password: string;
}

const ReviewerEnvSchema = z.object({
  REVIEWER_EMAIL: z.string().trim().toLowerCase().pipe(z.email()),
  // Generated, never chosen (`openssl rand -base64 24`), so guessing is hopeless even within the rate limit.
  REVIEWER_PASSWORD: z.string().min(24),
});

/** The one account a password signs in to, for app-directory reviewers; unset (or too short), the sign-in is off. */
export function parseReviewerSettings(env: unknown): ReviewerSettings | undefined {
  const parsed = ReviewerEnvSchema.safeParse(env);
  return parsed.success ? { email: parsed.data.REVIEWER_EMAIL, password: parsed.data.REVIEWER_PASSWORD } : undefined;
}
