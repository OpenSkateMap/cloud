import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { AppEnv } from "../env.ts";
import { parseAppleTokenSettings } from "../lib/auth-settings.ts";
import { success } from "../lib/envelope.ts";
import { errorResponses } from "../lib/errors.ts";
import { SignInMethodsSchema } from "../lib/me.ts";
import { createRouter } from "../lib/openapi-app.ts";
import { respondError } from "../lib/respond.ts";
import { answers, authedRoute, jsonBody } from "../lib/routes.ts";
import { EmailCodeRequestSchema, EmailSignInSchema, mailCode } from "../lib/sign-in-email.ts";
import { limitWrites, rateLimitByIp } from "../middleware/rate-limit.ts";
import { forgetAppleToken, rememberAppleToken, revokeAppleToken } from "../services/apple-tokens.ts";
import { redeemCode } from "../services/email-codes.ts";
import {
  emailIdentity,
  type IdTokenProvider,
  linkIdentity,
  SIGN_IN_PROVIDERS,
  type SignInMethod,
  unlinkProvider,
  verifyIdToken,
} from "../services/sign-in-methods.ts";
import type { Result } from "../lib/result.ts";
import type { AppError } from "../lib/errors.ts";

const SignInMethodsAnswerSchema = z.object({ signInMethods: SignInMethodsSchema }).openapi("SignInMethods");
const methodsAnswer = (name: string, description: string) => answers(SignInMethodsAnswerSchema, name, description);
const linkConflicts =
  "409 `already_linked_elsewhere` when this sign-in belongs to another account. One per provider: connecting another replaces the one you had.";

const linkGoogleRoute = authedRoute(
  {
    method: "post",
    path: "/v1/me/sign-in-methods/google",
    operationId: "linkGoogle",
    tags: ["account"],
    summary: "Connect a Google account as a way to sign in",
    description: linkConflicts,
    request: {
      body: jsonBody(
        z.object({ idToken: z.string().min(1).max(8192).openapi({ description: "Google's ID token (JWT)" }) }).openapi("LinkGoogleRequest"),
      ),
    },
    responses: methodsAnswer("LinkGoogleResponse", "Your sign-in methods now"),
  },
  limitWrites("profile"),
);

const linkAppleRoute = authedRoute(
  {
    method: "post",
    path: "/v1/me/sign-in-methods/apple",
    operationId: "linkApple",
    tags: ["account"],
    summary: "Connect Sign in with Apple as a way to sign in",
    description: linkConflicts,
    request: {
      body: jsonBody(
        z
          .object({
            idToken: z.string().min(1).openapi({ description: "Apple's identity token (JWT)" }),
            nonce: z.string().min(16).max(256).openapi({ description: "The raw nonce; the app sent its SHA-256 hex digest to Apple" }),
            authorizationCode: z
              .string()
              .min(1)
              .max(2048)
              .optional()
              .openapi({ description: "So deleting the account can revoke Apple's tokens" }),
          })
          .openapi("LinkAppleRequest"),
      ),
    },
    responses: methodsAnswer("LinkAppleResponse", "Your sign-in methods now"),
  },
  limitWrites("profile"),
);

const requestLinkCodeRoute = authedRoute(
  {
    method: "post",
    path: "/v1/me/sign-in-methods/email/code",
    operationId: "requestLinkEmailCode",
    tags: ["account"],
    summary: "Mail a 6-digit code to an address you want to sign in with",
    description: "The code works for 10 minutes and five tries, for this account only.",
    request: { body: jsonBody(EmailCodeRequestSchema) },
    responses: { 204: { description: "The code is on its way" }, ...errorResponses },
  },
  rateLimitByIp("AUTH_LIMITER"),
);

const linkEmailRoute = authedRoute(
  {
    method: "post",
    path: "/v1/me/sign-in-methods/email",
    operationId: "linkEmail",
    tags: ["account"],
    summary: "Connect an email address as a way to sign in",
    description: `${linkConflicts} A wrong or expired code is 422 \`invalid_code\`.`,
    request: { body: jsonBody(EmailSignInSchema) },
    responses: methodsAnswer("LinkEmailResponse", "Your sign-in methods now"),
  },
  limitWrites("profile"),
);

const unlinkRoute = authedRoute(
  {
    method: "delete",
    path: "/v1/me/sign-in-methods/{provider}",
    operationId: "unlinkSignInMethod",
    tags: ["account"],
    summary: "Remove a way to sign in",
    description: "409 `last_method` when it's the only one left. Removing Sign in with Apple also revokes Apple's tokens.",
    request: { params: z.object({ provider: z.enum(SIGN_IN_PROVIDERS) }) },
    responses: methodsAnswer("UnlinkSignInMethodResponse", "Your sign-in methods now"),
  },
  limitWrites("profile"),
);

const methodsReply = (c: Context<AppEnv>, result: Result<SignInMethod[], AppError>) =>
  result.isErr() ? respondError(c, result.error) : c.json(success({ signInMethods: result.value }), 200);

async function linkToken(c: Context<AppEnv>, provider: IdTokenProvider, idToken: string, nonce?: string) {
  const identity = await verifyIdToken(c.var.auth, provider, idToken, nonce);
  if (identity.isErr()) {
    return identity.error === "off"
      ? respondError(c, { code: "unavailable", message: "This way to sign in is not available right now" })
      : // Not a 401: the session is fine, only the token from the provider isn't.
        respondError(c, { code: "validation_failed", message: "The sign-in could not be verified" });
  }
  return linkIdentity(c.var.database.db, c.var.user.id, identity.value);
}

export const signInMethodRoutes = createRouter()
  .openapi(linkGoogleRoute, async (c) => {
    const linked = await linkToken(c, "google", c.req.valid("json").idToken);
    return linked instanceof Response ? linked : methodsReply(c, linked);
  })
  .openapi(linkAppleRoute, async (c) => {
    const { idToken, nonce, authorizationCode } = c.req.valid("json");
    const linked = await linkToken(c, "apple", idToken, nonce);
    if (linked instanceof Response) return linked;
    const apple = parseAppleTokenSettings(c.env);
    if (linked.isOk() && apple && authorizationCode) {
      const kept = await rememberAppleToken(c.var.database.db, apple, { userId: c.var.user.id, idToken, authorizationCode });
      if (kept.isErr()) console.warn("Apple refresh token not kept", { reason: kept.error });
    }
    return methodsReply(c, linked);
  })
  .openapi(requestLinkCodeRoute, async (c) => mailCode(c, { kind: "link", userId: c.var.user.id }, c.req.valid("json").email))
  .openapi(linkEmailRoute, async (c) => {
    const { email, code } = c.req.valid("json");
    const { db } = c.var.database;
    if (!(await redeemCode(db, c.var.auth.options.secret, { kind: "link", userId: c.var.user.id }, email, code))) {
      return respondError(c, { code: "invalid_code", message: "That code is wrong or has expired" });
    }
    return methodsReply(c, await linkIdentity(db, c.var.user.id, emailIdentity(email)));
  })
  .openapi(unlinkRoute, async (c) => {
    const { provider } = c.req.valid("param");
    const { db } = c.var.database;
    const unlinked = await unlinkProvider(db, c.var.user.id, provider);
    const apple = parseAppleTokenSettings(c.env);
    if (unlinked.isOk() && provider === "apple" && apple) {
      const revoked = await revokeAppleToken(db, apple, c.var.user.id);
      // A token Apple didn't take back stays, so deleting the account tries again.
      if (revoked.isOk()) await forgetAppleToken(db, c.var.user.id);
      else console.error("Apple token revocation failed", { reason: revoked.error });
    }
    return methodsReply(c, unlinked);
  });
