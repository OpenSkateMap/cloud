import { z } from "zod";
import { prefersMarkdown } from "./accept.ts";
import { cardFonts } from "../site/fonts.ts";
import { glyphs, photoURL } from "../map/pins.ts";
import { appStoreLink, escapeHTML, landingPolicy, layout, type ShareImage } from "../site/layout.ts";
import { site } from "../site/site.ts";
import { kindTitles, spotCardDesign, spotKinds } from "../site/spot-card-layout.ts";
import { pageHeaders, readAPI, type WorkerEnv } from "./api.ts";
import { cityGuidesResponse, cityPagePath, cityPageResponse, cityPinsPath, cityPinsResponse, citySitemapPath } from "./city-routes.ts";
import { composeSpotCard } from "./spot-card.ts";

export type { WorkerEnv };

export type HandlerOptions = {
  cache?: Pick<Cache, "match" | "put"> | undefined;
  fetchPhoto?: (url: string) => Promise<Response>;
};

export const SpotCardSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  kind: z.enum(spotKinds),
  city: z.string().nullable(),
  citySlug: z.string().nullable().optional(),
  cover: z.strictObject({ key: z.string(), width: z.int(), height: z.int(), thumbhash: z.string() }).nullable(),
  version: z.int(),
});
export type SpotCard = z.infer<typeof SpotCardSchema>;

const CardEnvelopeSchema = z.object({ ok: z.literal(true), data: SpotCardSchema });

const cacheSeconds = { page: 300, card: 86_400 } as const;

const spotPagePath = /^\/spots\/([\w-]{1,64})\/?$/;
const collectionPagePath = /^\/collections\/[\w-]{1,64}(?:\/map)?\/?$/;
const cardPath = /^\/cards\/spots\/([\w-]{1,64})\/(\d+)-(\d+)\.jpg$/;
const connectPath = /^\/connect\/([A-Za-z0-9-]{8,16})\/?$/;

export const cardImagePath = (card: Pick<SpotCard, "id" | "version">) => `/cards/spots/${card.id}/${card.version}-${spotCardDesign}.jpg`;

const placeLine = (card: SpotCard) => (card.city ? `${kindTitles[card.kind]} in ${card.city}` : `A ${kindTitles[card.kind].toLowerCase()} spot`);

const kindWords = { street: "street", park: "park", diy: "DIY", plaza: "plaza" } as const satisfies Record<SpotCard["kind"], string>;

export const spotDescription = (card: SpotCard) =>
  `${card.title}, a ${kindWords[card.kind]} skate spot${card.city ? ` in ${card.city}` : ""}. See photos and what's there to skate in ${site.name}.`;

const fetchCard = (env: WorkerEnv, id: string, visitor: string | null) => readAPI(env, `/v1/spots/${encodeURIComponent(id)}/card`, visitor, CardEnvelopeSchema);

function spotHero({ cover, kind }: SpotCard) {
  if (cover) return `<img class="spot-cover" src="${escapeHTML(photoURL(cover.key))}" alt="">`;
  const { stroke, fill } = glyphs[kind];
  return `<span class="pin" data-kind="${kind}" aria-hidden="true"><svg viewBox="0 0 24 24">
${stroke ? `<path d="${stroke}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>` : ""}
${fill ? `<path d="${fill}" fill="currentColor" fill-rule="evenodd"/>` : ""}
</svg></span>`;
}

function spotPage(card: SpotCard) {
  const share: ShareImage = { url: `${site.origin}${cardImagePath(card)}`, alt: `${card.title}: ${placeLine(card)}. Shared on ${site.name}.` };
  const meta = [kindTitles[card.kind], card.city].filter(Boolean).join(" · ");
  return layout({
    title: `${card.title} on ${site.name}`,
    description: spotDescription(card),
    card: share,
    url: `${site.origin}/spots/${card.id}`,
    noindex: true,
    body: `<article class="spot">
${spotHero(card)}
<h1>${escapeHTML(card.title)}</h1>
<p class="meta">${escapeHTML(meta)}</p>
<p>Get the pin and directions in the app.</p>
<div class="spot-actions">
${appStoreLink}
${card.city && card.citySlug ? `<a href="/cities/${escapeHTML(card.citySlug)}">More spots in ${escapeHTML(card.city)}</a>` : ""}
</div>
</article>`,
  });
}

// Reached when the app isn't installed (or the link opened in a browser): the code goes on to the app by its own scheme.
export function connectPage(rawCode: string) {
  const code = rawCode.toUpperCase().replaceAll("-", "");
  return layout({
    title: `Approve an AI agent on ${site.name}`,
    description: `An AI agent asked to add spots to ${site.name} for you.`,
    card: { url: `${site.origin}/apple-touch-icon.png`, alt: site.name, width: 180, height: 180 },
    noindex: true,
    body: `<h1>Approve on your phone</h1>
<p class="lede">An AI agent asked to add spots to ${site.name} for you. Open the app to approve or turn it down.</p>
<p class="code">${escapeHTML(`${code.slice(0, 4)}-${code.slice(4)}`)}</p>
<p><a class="button" href="openskatemap://connect/${encodeURIComponent(code)}">Open ${site.name}</a></p>
<p class="soon">No app yet? <a href="${site.testFlight}">Get ${site.name} on TestFlight</a></p>`,
  });
}

function appPage(html: string, url: URL, seconds: number, status: 200 | 404, hasCover = false) {
  const path = escapeHTML(url.pathname.slice(1).replace(/\/$/, ""));
  const tags = `<meta name="apple-itunes-app" content="app-id=${site.appStoreId}, app-argument=${site.origin}/${path}">
<script defer src="/open-in-app.js" data-app-url="openskatemap://${path}"></script>`;
  return new Response(html.replace("</head>", `${tags}\n</head>`), {
    status,
    headers: pageHeaders(seconds, { appLink: true, imageOrigins: hasCover ? [site.photos] : [] }),
  });
}

async function fallbackPage(env: WorkerEnv, url: URL, asset: "/spot" | "/collection", seconds: number, status: 200 | 404) {
  const page = await env.ASSETS.fetch(new Request(new URL(asset, url)));
  if (!page.ok) return new Response("This page is unavailable right now", { status: 503, headers: { "Cache-Control": "no-store" } });
  return appPage(await page.text(), url, seconds, status);
}

async function respondToSpotPage(env: WorkerEnv, request: Request, url: URL, id: string) {
  let card: SpotCard | undefined;
  try {
    card = await fetchCard(env, id, request.headers.get("cf-connecting-ip"));
  } catch (error) {
    console.error("Spot card lookup failed", { name: error instanceof Error ? error.name : typeof error });
    return fallbackPage(env, url, "/spot", 0, 200);
  }
  if (!card) return fallbackPage(env, url, "/spot", cacheSeconds.page, 404);
  return appPage(spotPage(card), url, cacheSeconds.page, 200, !!card.cover);
}

async function respondToCard(env: WorkerEnv, request: Request, url: URL, id: string, version: number, design: number, fetchPhoto: (url: string) => Promise<Response>) {
  let card: SpotCard | undefined;
  try {
    card = await fetchCard(env, id, request.headers.get("cf-connecting-ip"));
  } catch (error) {
    console.error("Spot card lookup failed", { name: error instanceof Error ? error.name : typeof error });
    return new Response("The card is unavailable right now", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!card) return new Response("No such spot", { status: 404, headers: { "Cache-Control": `public, max-age=${cacheSeconds.page}` } });
  if (card.version !== version || design !== spotCardDesign) {
    return new Response(null, { status: 301, headers: { Location: cardImagePath(card), "Cache-Control": `public, max-age=${cacheSeconds.page}` } });
  }
  const part = async (path: string) => {
    const response = await env.ASSETS.fetch(new Request(new URL(`/${path}`, url)));
    if (!response.ok || !response.body) throw new Error(`Missing card part ${path}`);
    return response.body;
  };
  let cover: ReadableStream<Uint8Array> | undefined;
  if (card.cover) {
    const photo = await fetchPhoto(`${site.photos}/${card.cover.key}`).catch(() => undefined);
    cover = photo?.ok && photo.body ? photo.body : undefined;
  }
  // A card drawn without its cover is served but never kept, so the next request tries the photo again.
  const cacheControl = card.cover && !cover ? "no-store" : `public, max-age=${cacheSeconds.card}`;
  try {
    const image = await composeSpotCard(
      { name: card.title, kind: card.kind, city: card.city },
      // Images fetches fonts by URL; this deployment's own origin, so a preview draws with the fonts it ships.
      { images: env.IMAGES, cover, part, fontURL: (font) => new URL(`/fonts/${cardFonts[font]}`, url).href },
    );
    return image.response({ headers: { "Cache-Control": cacheControl, "X-Robots-Tag": "noindex" } });
  } catch (error) {
    console.error("Spot card render failed", { name: error instanceof Error ? error.name : typeof error, code: error instanceof Error && "code" in error ? error.code : undefined });
    return new Response("The card couldn't be drawn", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

// The Cache API, not Workers Cache, which would count every static asset request as a Worker request.
// The landing page's analytics reach PostHog through this first-party path, which ad blockers leave alone.
export const analyticsPath = "/ph/";

function proxyAnalytics(request: Request, url: URL) {
  const path = url.pathname.slice(analyticsPath.length - 1);
  const host = path.startsWith("/static/") ? "us-assets.i.posthog.com" : "us.i.posthog.com";
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("X-Forwarded-For", ip);
  const body = request.method === "GET" || request.method === "HEAD" ? null : request.body;
  return fetch(new Request(`https://${host}${path}${url.search}`, { method: request.method, headers, body }));
}

// Pages with a Markdown twin, which the Worker sees first (`runWorkerFirst`) to answer `Accept: text/markdown`.
export const markdownTwins: Record<string, string> = { "/": "/index.md", "/privacy": "/privacy.md", "/terms": "/terms.md", "/support": "/support.md", "/agents": "/agents.md" };

async function serveStatic(env: WorkerEnv, request: Request, url: URL) {
  const twin = markdownTwins[url.pathname];
  if (twin === undefined || (request.method !== "GET" && request.method !== "HEAD")) return env.ASSETS.fetch(request);
  let response = prefersMarkdown(request.headers.get("Accept")) ? await env.ASSETS.fetch(new Request(new URL(twin, url), request)) : undefined;
  if (!response?.ok && response?.status !== 304) response = await env.ASSETS.fetch(request);
  const varied = new Response(response.body, response);
  varied.headers.append("Vary", "Accept");
  // On Cloudflare, _headers' detach of the site-wide policy doesn't reach a response the Worker serves, so the landing
  // page would carry both policies; its own <meta> policy needs only frame-ancestors from the header.
  if (url.pathname === "/") varied.headers.set("Content-Security-Policy", landingPolicy);
  return varied;
}

export function createHandler({ cache, fetchPhoto = (url) => fetch(url, { signal: AbortSignal.timeout(5000) }) }: HandlerOptions = {}) {
  return async (request: Request, env: WorkerEnv, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname.startsWith(analyticsPath)) return proxyAnalytics(request, url);
    const connect = connectPath.exec(url.pathname);
    if (connect?.[1]) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      return new Response(request.method === "HEAD" ? null : connectPage(connect[1]), { headers: { ...pageHeaders(0), "Cache-Control": "no-store" } });
    }
    const page = spotPagePath.exec(url.pathname);
    const collection = collectionPagePath.test(url.pathname);
    const image = cardPath.exec(url.pathname);
    const city = cityPagePath.exec(url.pathname);
    const pins = cityPinsPath.exec(url.pathname);
    const cityList = url.pathname === "/cities" || url.pathname === "/cities/" || url.pathname === citySitemapPath;
    if (!page && !collection && !image && !city && !pins && !cityList) return serveStatic(env, request, url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    if (url.pathname.length > 1 && url.pathname.endsWith("/") && (city || cityList)) {
      return new Response(null, { status: 301, headers: { Location: url.pathname.slice(0, -1), "Cache-Control": `public, max-age=${cacheSeconds.card}` } });
    }
    const visitor = request.headers.get("cf-connecting-ip");
    // The path alone keys the cache: a query string would otherwise force a fresh API call and Images render per request.
    const key = new Request(new URL(url.pathname, url.origin), { method: "GET" });
    let response = await cache?.match(key);
    if (!response) {
      if (page?.[1]) response = await respondToSpotPage(env, request, url, page[1]);
      else if (collection) response = await fallbackPage(env, url, "/collection", cacheSeconds.page, 200);
      else if (image) response = await respondToCard(env, request, url, image[1] ?? "", Number(image[2]), Number(image[3]), fetchPhoto);
      else if (pins) response = await cityPinsResponse(env, pins[1], visitor);
      else if (city?.[1]) response = await cityPageResponse(env, url, city[1], visitor);
      else response = await cityGuidesResponse(env, url, visitor);
      if (cache && /\bmax-age=[1-9]/.test(response.headers.get("Cache-Control") ?? "")) ctx.waitUntil(cache.put(key, response.clone()));
    }
    return request.method === "HEAD" ? new Response(null, response) : response;
  };
}

const apiHealth = "https://api.openskatemap.app/v1/health";

/**
 * The API's uptime check, from outside it: DNS, TLS, the Worker, Hyperdrive and the database. A failure throws, which
 * Workers Issues turns into an email (automations on openskatemap-web).
 */
export async function checkAPIHealth(fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<void> {
  const response = await fetcher(apiHealth, { signal: AbortSignal.timeout(10_000) });
  const body: unknown = await response.json().catch(() => null);
  const healthy = response.ok && typeof body === "object" && body !== null && JSON.stringify(body).includes('"database":"ok"');
  if (!healthy) throw new Error(`API health check failed with ${response.status}`);
}
