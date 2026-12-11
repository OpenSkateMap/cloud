import { z } from "@hono/zod-openapi";
import { success } from "../lib/envelope.ts";
import { createRouter } from "../lib/openapi-app.ts";
import { respondError } from "../lib/respond.ts";
import { answers, publicRoute } from "../lib/routes.ts";
import { CityGuideSchema, CityGuideSummarySchema, SpotPinSchema } from "../lib/spot-schemas.ts";
import { withDatabase } from "../middleware/with-database.ts";
import { cityGuide, cityGuideSummaries, spotPins } from "../services/city-guides.ts";

const GUIDE_MAX_AGE_SECONDS = 300;

const getCityGuidesRoute = publicRoute(
  {
    method: "get",
    path: "/v1/city-guides",
    operationId: "getCityGuides",
    tags: ["spots"],
    summary: "Every city with public spots, for the website's city pages",
    description: "Each city's slug, name, country and how many published public spots it has, by name. Cacheable for a few minutes.",
    responses: answers(z.object({ cities: z.array(CityGuideSummarySchema) }), "GetCityGuidesResponse", "Every city with a published public spot"),
  },
  withDatabase,
);

const getCityGuideRoute = publicRoute(
  {
    method: "get",
    path: "/v1/city-guides/{slug}",
    operationId: "getCityGuide",
    tags: ["spots"],
    summary: "A city's public spots, for its page on the website",
    description:
      "Each published public spot's name, kind, cover, point and what's there to skate. Never its description, credits or who added it. Not found for a city without public spots. Cacheable for a few minutes.",
    request: { params: z.object({ slug: z.string().regex(/^[a-z0-9-]{1,64}$/) }) },
    responses: answers(CityGuideSchema, "GetCityGuideResponse", "The city and its spots"),
  },
  withDatabase,
);

const getSpotPinsRoute = publicRoute(
  {
    method: "get",
    path: "/v1/spot-pins",
    operationId: "getSpotPins",
    tags: ["spots"],
    summary: "Every public spot as a map pin, for the website's map",
    description:
      "Each published public spot's name, kind, cover and point, as the apps' map shows anyone. Never its description, credits or who added it. Cacheable for a few minutes.",
    responses: answers(z.object({ pins: z.array(SpotPinSchema) }), "GetSpotPinsResponse", "Every published public spot"),
  },
  withDatabase,
);

export const cityGuides = createRouter()
  .openapi(getSpotPinsRoute, async (c) => {
    c.header("Cache-Control", `public, max-age=${GUIDE_MAX_AGE_SECONDS}`);
    return c.json(success({ pins: await spotPins(c.var.database.db) }), 200);
  })
  .openapi(getCityGuidesRoute, async (c) => {
    c.header("Cache-Control", `public, max-age=${GUIDE_MAX_AGE_SECONDS}`);
    return c.json(success({ cities: await cityGuideSummaries(c.var.database.db) }), 200);
  })
  .openapi(getCityGuideRoute, async (c) => {
    const guide = await cityGuide(c.var.database.db, c.req.valid("param").slug);
    c.header("Cache-Control", `public, max-age=${GUIDE_MAX_AGE_SECONDS}`);
    if (!guide) return respondError(c, { code: "not_found", message: "No city with public spots by this slug" });
    return c.json(success(guide), 200);
  });
