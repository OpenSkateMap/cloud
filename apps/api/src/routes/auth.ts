import { z } from "@hono/zod-openapi";
import { APIError } from "better-auth/api";
import { verifyAppleNotification } from "../auth/apple-notifications.ts";
import { success } from "../lib/envelope.ts";
import { parseAppleTokenSettings, parseAuthSettings } from "../lib/auth-settings.ts";
import { errorResponses } from "../lib/errors.ts";
import { logFailure } from "../lib/log.ts";
import { MeSchema } from "../lib/me.ts";
import { createRouter } from "../lib/openapi-app.ts";
import { respondError } from "../lib/respond.ts";
import { answers, authedRoute, jsonBody, publicRoute } from "../lib/routes.ts";
import { openSession, sessionAnswer } from "../lib/sessions.ts";
import { EmailCodeRequestSchema, EmailSignInSchema, mailCode } from "../lib/sign-in-email.ts";
import { rateLimitByIp } from "../middleware/rate-limit.ts";
import { withAuth } from "../middleware/with-auth.ts";
import { withDatabase } from "../middleware/with-database.ts";
import { applyAppleAccountEvent } from "../services/apple-account-events.ts";
import { rememberAppleToken } from "../services/apple-tokens.ts";
import { redeemCode } from "../services/email-codes.ts";
import { accountFor, emailIdentity, verifyIdToken } from "../services/sign-in-methods.ts";

const SignInWithAppleSchema = z
  .object({
    idToken: z.string().min(1).openapi({ description: "Apple's identity token (JWT) from ASAuthorizationAppleIDCredential" }),
    nonce: z.string().min(16).max(256).openapi({ description: "The raw nonce; the app sent its SHA-256 hex digest to Apple" }),
    givenName: z.string().trim().min(1).max(100).optional().openapi({ description: "Only on the first sign-in" }),
    familyName: z.string().trim().min(1).max(100).optional().openapi({ description: "Only on the first sign-in" }),
    authorizationCode: z
      .string()
      .min(1)
      .max(2048)
      .optional()
      .openapi({ description: "ASAuthorizationAppleIDCredential.authorizationCode, so deleting the account can revoke Apple's tokens" }),
  })
  .openapi("SignInWithAppleRequest");

const SignInWithGoogleSchema = z
  .object({
    idToken: z.string().min(1).max(8192).openapi({ description: "Google's ID token (JWT) from GIDGoogleUser.idToken" }),
    nonce: z.string().min(16).max(256).optional().openapi({ description: "The raw nonce the app passed to Google Sign-In, if any" }),
  })
  .openapi("SignInWithGoogleRequest");

const SessionSchema = z
  .object({
    token: z.string().openapi({ description: "Send as `Authorization: Bearer <token>`" }),
    user: MeSchema,
  })
  .openapi("Session");

const signInRoute = publicRoute(
  {
    method: "post",
    path: "/v1/auth/apple",
    operationId: "signInWithApple",
    tags: ["auth"],
    summary: "Sign in (or sign up) with a Sign in with Apple identity token",
    request: { body: jsonBody(SignInWithAppleSchema) },
    responses: answers(SessionSchema, "SessionResponse", "Signed in; the token opens a session"),
  },
  rateLimitByIp("AUTH_LIMITER"),
  withDatabase,
  withAuth,
);

const signInWithGoogleRoute = publicRoute(
  {
    method: "post",
    path: "/v1/auth/google",
    operationId: "signInWithGoogle",
    tags: ["auth"],
    summary: "Sign in (or sign up) with a Google ID token",
    description:
      "A Google account nobody has connected makes a new account, unless its email already belongs to one: then 409 `email_in_use` (sign in the way you did before, then connect Google in Settings).",
    request: { body: jsonBody(SignInWithGoogleSchema) },
    responses: answers(SessionSchema, "SignInWithGoogleResponse", "Signed in; the token opens a session"),
  },
  rateLimitByIp("AUTH_LIMITER"),
  withDatabase,
  withAuth,
);

const requestEmailCodeRoute = publicRoute(
  {
    method: "post",
    path: "/v1/auth/email/code",
    operationId: "requestEmailSignInCode",
    tags: ["auth"],
    summary: "Mail a 6-digit sign-in code to an address",
    description: "The code works for 10 minutes and five tries; asking again replaces it. Answered the same whether or not anyone uses the address.",
    request: { body: jsonBody(EmailCodeRequestSchema) },
    responses: { 204: { description: "The code is on its way" }, ...errorResponses },
  },
  rateLimitByIp("AUTH_LIMITER"),
  withDatabase,
);

const signInWithEmailRoute = publicRoute(
  {
    method: "post",
    path: "/v1/auth/email",
    operationId: "signInWithEmail",
    tags: ["auth"],
    summary: "Sign in (or sign up) with an emailed code",
    description:
      "Opens the account that signs in with this address, or makes one. An address that belongs to an account signing in another way is 409 `email_in_use`; a wrong or expired code is 422 `invalid_code`.",
    request: { body: jsonBody(EmailSignInSchema) },
    responses: answers(SessionSchema, "SignInWithEmailResponse", "Signed in; the token opens a session"),
  },
  rateLimitByIp("AUTH_LIMITER"),
  withDatabase,
  withAuth,
);

const appleNotificationRoute = publicRoute(
  {
    method: "post",
    path: "/v1/auth/apple/notifications",
    operationId: "receiveAppleNotification",
    tags: ["auth"],
    summary: "Apple's server-to-server notices about Sign in with Apple accounts (registered on the App ID)",
    request: {
      body: jsonBody(
        z
          .object({ payload: z.string().min(1).max(8192).openapi({ description: "A JWT signed by Apple" }) })
          .openapi("AppleNotification"),
      ),
    },
    responses: answers(z.object({ received: z.literal(true) }), "AppleNotificationResponse", "Read; Apple stops sending it"),
  },
  withDatabase,
);

const signOutRoute = authedRoute({
  method: "post",
  path: "/v1/auth/logout",
  operationId: "signOut",
  tags: ["auth"],
  summary: "End this session",
  responses: answers(z.object({ signedOut: z.literal(true) }), "SignOutResponse", "The session no longer works"),
});

export const auth = createRouter()
  .openapi(signInRoute, async (c) => {
    const { idToken, nonce, givenName, familyName, authorizationCode } = c.req.valid("json");
    let result;
    try {
      result = await c.var.auth.api.signInSocial({
        body: {
          provider: "apple",
          idToken: {
            token: idToken,
            nonce,
            ...((givenName || familyName) && { user: { name: { firstName: givenName ?? "", lastName: familyName ?? "" } } }),
          },
        },
        headers: c.req.raw.headers,
      });
    } catch (error) {
      if (error instanceof APIError && error.statusCode < 500) {
        return respondError(c, { code: "auth_required", message: "Sign in with Apple could not be verified" });
      }
      logFailure("Sign in with Apple failed", error);
      return respondError(c, { code: "unavailable", message: "Sign in is not available right now" });
    }
    if (!("token" in result) || !result.token) {
      return respondError(c, { code: "auth_required", message: "Sign in with Apple could not be verified" });
    }
    const apple = parseAppleTokenSettings(c.env);
    if (apple && authorizationCode) {
      const kept = await rememberAppleToken(c.var.database.db, apple, { userId: result.user.id, idToken, authorizationCode });
      if (kept.isErr()) console.warn("Apple refresh token not kept", { reason: kept.error });
    }
    return sessionAnswer(c, result.token, result.user.id);
  })
  .openapi(signInWithGoogleRoute, async (c) => {
    const { idToken, nonce } = c.req.valid("json");
    const identity = await verifyIdToken(c.var.auth, "google", idToken, nonce);
    if (identity.isErr()) {
      if (identity.error === "off") return respondError(c, { code: "unavailable", message: "Sign in with Google is not available right now" });
      return respondError(c, { code: "auth_required", message: "Sign in with Google could not be verified" });
    }
    const userId = await accountFor(c.var.database.db, identity.value);
    if (userId.isErr()) return respondError(c, userId.error);
    return openSession(c, userId.value);
  })
  .openapi(requestEmailCodeRoute, async (c) => mailCode(c, { kind: "sign-in" }, c.req.valid("json").email))
  .openapi(signInWithEmailRoute, async (c) => {
    const { email, code } = c.req.valid("json");
    const { db } = c.var.database;
    if (!(await redeemCode(db, c.var.auth.options.secret, { kind: "sign-in" }, email, code))) {
      return respondError(c, { code: "invalid_code", message: "That code is wrong or has expired" });
    }
    const userId = await accountFor(db, emailIdentity(email));
    if (userId.isErr()) return respondError(c, userId.error);
    return openSession(c, userId.value);
  })
  .openapi(appleNotificationRoute, async (c) => {
    const settings = parseAuthSettings(c.env);
    if (!settings) {
      console.error("Auth settings are missing or invalid");
      return respondError(c, { code: "internal_error", message: "Something went wrong on our side" });
    }
    const event = await verifyAppleNotification(c.req.valid("json").payload, settings.appleBundleIds);
    if (event.isErr()) {
      console.warn("Apple notification refused", { reason: event.error });
      return respondError(c, { code: "forbidden", message: "This isn't a notice from Apple" });
    }
    const outcome = await applyAppleAccountEvent(c.var.database.db, event.value);
    console.log("Apple account event", { type: event.value.type, outcome });
    return c.json(success({ received: true as const }), 200);
  })
  .openapi(signOutRoute, async (c) => {
    await c.var.auth.api.signOut({ headers: c.req.raw.headers });
    return c.json(success({ signedOut: true as const }), 200);
  });
