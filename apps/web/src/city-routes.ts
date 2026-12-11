import { site } from "../site/site.ts";
import { pageHeaders, readAPI, type WorkerEnv } from "./api.ts";
import { citiesPage, citiesSitemap, CityGuideEnvelopeSchema, CityGuidesEnvelopeSchema, cityPage } from "./cities.ts";

export const cityPagePath = /^\/cities\/([a-z0-9-]{1,64})\/?$/;
export const citySitemapPath = "/sitemap-cities.xml";

const pageSeconds = 300;

const failed = (error: unknown) => {
  console.error("City guide lookup failed", { name: error instanceof Error ? error.name : typeof error });
  return new Response("This page is unavailable right now", { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
};

async function notFound(env: WorkerEnv, url: URL) {
  const page = await env.ASSETS.fetch(new Request(new URL("/404", url)));
  return new Response(page.body, { status: 404, headers: pageHeaders(pageSeconds) });
}

export async function cityPageResponse(env: WorkerEnv, url: URL, slug: string, visitor: string | null) {
  let guide;
  try {
    guide = await readAPI(env, `/v1/city-guides/${slug}`, visitor, CityGuideEnvelopeSchema);
  } catch (error) {
    return failed(error);
  }
  if (!guide) return notFound(env, url);
  return new Response(cityPage(guide), { headers: pageHeaders(pageSeconds, { index: true, imageOrigins: [site.photos] }) });
}

/** The cities index and the sitemap of every city page, both from the API's list. */
export async function cityGuidesResponse(env: WorkerEnv, url: URL, visitor: string | null) {
  let cities;
  try {
    cities = (await readAPI(env, "/v1/city-guides", visitor, CityGuidesEnvelopeSchema))?.cities ?? [];
  } catch (error) {
    return failed(error);
  }
  if (url.pathname === citySitemapPath) {
    return new Response(citiesSitemap(cities), { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": `public, max-age=${pageSeconds}` } });
  }
  return new Response(citiesPage(cities), { headers: pageHeaders(pageSeconds, { index: true }) });
}
