import { z } from "@hono/zod-openapi";
import { success } from "../lib/envelope.ts";
import { MeSchema, toMe } from "../lib/me.ts";
import { createRouter } from "../lib/openapi-app.ts";
import { parseAppleTokenSettings } from "../lib/auth-settings.ts";
import { answers, authedRoute, jsonBody } from "../lib/routes.ts";
import { ContributorStatsSchema, CuratorApplicationDraftSchema, CuratorApplicationSchema, TimeZoneSchema } from "../lib/contributor-schemas.ts";
import { reply } from "../lib/respond.ts";
import { sharedAnswer } from "../lib/shared-answer.ts";
import { limitWrites } from "../middleware/rate-limit.ts";
import { deleteAccount, eraseElsewhere } from "../services/account.ts";
import { applyToCurate, curatorStanding } from "../services/curators.ts";
import { signInMethods } from "../services/sign-in-methods.ts";
import { contributorStats, typicalReviewHours } from "../services/stats.ts";

const TYPICAL_REVIEW_SECONDS = 3600;

const getMeRoute = authedRoute({
  method: "get",
  path: "/v1/me",
  operationId: "getMe",
  tags: ["account"],
  summary: "The signed-in account",
  responses: answers(MeSchema, "MeResponse", "The account"),
});

const deleteMeRoute = authedRoute({
  method: "delete",
  path: "/v1/me",
  operationId: "deleteMe",
  tags: ["account"],
  summary: "Delete the signed-in account now",
  description:
    "Deletes the account, its sessions, its Sign in with Apple link, its profile and its unused photos at once. Spots and submitted photos stay without attribution. Apple's tokens for the app are revoked first.",
  responses: answers(z.object({ deleted: z.literal(true) }), "DeleteMeResponse", "The account no longer exists"),
});

const getMyStatsRoute = authedRoute({
  method: "get",
  path: "/v1/me/stats",
  operationId: "getMyStats",
  tags: ["contribute"],
  summary: "Your points, level and weekly streak",
  description:
    "Computed on every call from what you sent and what curators decided (`typicalReviewHours`, everyone's, is up to an hour old). Points come only with approval (a new spot 25; a photo 5, three per spot, and 10 once for a spot's first photos; a video link 10, two per spot; a fact edit 5, once per spot a week; a check made at the spot 2, once per spot a week and five a day). A week counts when you sent anything (rejections keep it unless as spam), checked a spot there, or decided someone's change.",
  request: { query: z.object({ timeZone: TimeZoneSchema.default("UTC") }) },
  responses: answers(ContributorStatsSchema, "GetMyStatsResponse", "Your numbers now"),
});

const applyToCurateRoute = authedRoute(
  {
    method: "post",
    path: "/v1/me/curator-applications",
    operationId: "applyToCurate",
    tags: ["account"],
    summary: "Apply to curate a city",
    description:
      "Open while `Me.curatorInvite` names the city: 10 of your new spots on the map there, nothing of yours rejected in 30 days, not its curator yet, no application waiting and none declined in 90 days. Otherwise, or once one is waiting, 409. Admins decide.",
    request: { body: jsonBody(CuratorApplicationDraftSchema) },
    responses: answers(CuratorApplicationSchema, "ApplyToCurateResponse", "Your application, waiting for an admin"),
  },
  limitWrites("outreach"),
);

export const me = createRouter()
  .openapi(getMeRoute, async (c) => {
    const { db } = c.var.database;
    return c.json(success(await toMe(c.var.user, c.env, await curatorStanding(db, c.var.user), await signInMethods(db, c.var.user.id))), 200);
  })
  .openapi(getMyStatsRoute, async (c) => {
    const { db } = c.var.database;
    // Everyone's figure, so one answer per data centre an hour; the key is a URL no route serves.
    const typical = () =>
      sharedAnswer(
        {
          key: new URL("/internal/typical-review-hours", c.req.url).href,
          seconds: TYPICAL_REVIEW_SECONDS,
          schema: ContributorStatsSchema.shape.typicalReviewHours,
          waitUntil: (promise) => c.executionCtx.waitUntil(promise),
        },
        () => typicalReviewHours(db),
      );
    return reply(c, await contributorStats(db, c.var.user.id, c.req.valid("query").timeZone, typical));
  })
  .openapi(applyToCurateRoute, async (c) => reply(c, await applyToCurate(c.var.database.db, c.var.user, c.req.valid("json"))))
  .openapi(deleteMeRoute, async (c) => {
    await deleteAccount(c.var.database.db, c.env.PHOTOS, c.var.user.id, { apple: parseAppleTokenSettings(c.env) });
    for (const erasure of eraseElsewhere(c.env, c.var.user.id)) c.executionCtx.waitUntil(erasure);
    return c.json(success({ deleted: true as const }), 200);
  });
