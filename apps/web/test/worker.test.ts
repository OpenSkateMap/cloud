import { describe, expect, test } from "bun:test";
import config from "../wrangler.jsonc";
import { pageStylesheet } from "../site/layout.ts";
import { layOutSpotCard, spotCardTile } from "../site/spot-card-layout.ts";
import type { Pins } from "../map/pins.ts";
import type { CityGuide, CityGuideSummary } from "../src/cities.ts";
import { analyticsPath, cardImagePath, checkAPIHealth, createHandler, markdownTwins, type SpotCard, type WorkerEnv } from "../src/handler.ts";

const card: SpotCard = {
  id: "0199d3c4-7a51-7b20-9f6e-2b8f0c1d4e5a",
  title: "Southbank Undercroft",
  kind: "plaza",
  city: "London",
  cover: { key: "photos/cover.jpg", width: 1600, height: 1200, thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI" },
  version: 42,
};

type Draw = { kind: "image" | "text"; label: string; transforms: ImageTransform[]; options: ImageDrawOptions | undefined };

type FakeTransformer = ImageTransformer & { label: string; transforms: ImageTransform[] };

const guide: CityGuide = {
  slug: "london",
  name: "London",
  countryCode: "GB",
  spots: [
    { id: card.id, title: "Southbank Undercroft", kind: "plaza", cover: card.cover, obstacles: ["ledges", "banks"], latitude: 51.5065, longitude: -0.1167 },
    { id: "bare", title: "Stockwell <Bench>", kind: "street", cover: null, obstacles: [], latitude: 51.47, longitude: -0.12 },
  ],
};

function fakes(cards: Record<string, SpotCard | "error">, guides: { cities?: CityGuideSummary[] | "error"; guides?: CityGuide[] } = {}) {
  const apiCalls: Request[] = [];
  const draws: Draw[] = [];
  const texts: { content: string; options: TextOptions }[] = [];
  const outputs: string[] = [];
  // Each stream the Worker hands to Images, named by where it came from: an asset's path, or "cover".
  const streams = new WeakMap<ReadableStream, string>();
  const named = (response: Response, label: string) => (response.body && streams.set(response.body, label), response);
  const transformer = (label: string, transforms: ImageTransform[] = []): FakeTransformer => ({
    label,
    transforms,
    transform: (transform) => transformer(label, [...transforms, transform]),
    draw(image, options) {
      const drawn = "label" in image ? (image as FakeTransformer) : transformer("stream");
      draws.push({ kind: drawn.label.startsWith("text:") ? "text" : "image", label: drawn.label, transforms: drawn.transforms, options });
      return transformer(label, transforms);
    },
    output: async () => {
      outputs.push(label);
      return {
        response: (options) => new Response("jpeg", { headers: { "Content-Type": "image/jpeg", ...Object.fromEntries(new Headers(options?.headers)) } }),
        contentType: () => "image/jpeg",
        image: () => new Response("jpeg").body!,
      };
    },
  });
  const env: WorkerEnv = {
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const head = path === "/spot" || path === "/collection" ? "<head></head>" : "";
        return named(new Response(`${head}asset ${path}`), path);
      },
    },
    API: {
      async fetch(request) {
        apiCalls.push(request);
        const path = new URL(request.url).pathname;
        if (path === "/v1/spot-pins") return Response.json({ ok: true, data: { pins: guide.spots.map(({ obstacles: _, ...pin }) => pin) } });
        if (path === "/v1/city-guides") {
          if (guides.cities === "error") return new Response("boom", { status: 500 });
          return Response.json({ ok: true, data: { cities: guides.cities ?? [] } });
        }
        if (path.startsWith("/v1/city-guides/")) {
          const found = guides.guides?.find((entry) => path.endsWith(`/${entry.slug}`));
          return found ? Response.json({ ok: true, data: found }) : Response.json({ ok: false, error: { code: "not_found" } }, { status: 404 });
        }
        const id = new URL(request.url).pathname.split("/")[3] ?? "";
        const found = cards[id];
        if (found === "error") return new Response("boom", { status: 500 });
        if (!found) return Response.json({ ok: false, error: { code: "not_found" } }, { status: 404 });
        return Response.json({ ok: true, data: found });
      },
    },
    IMAGES: {
      input: (stream) => transformer(stream instanceof ReadableStream ? (streams.get(stream) ?? "stream") : "stream"),
      text: (content, options) => {
        texts.push({ content, options });
        return transformer(`text:${content}`);
      },
    },
  };
  return { env, apiCalls, draws, texts, outputs, named };
}

const memoryCache = () => {
  const entries = new Map<string, Response>();
  return {
    entries,
    match: async (request: RequestInfo | URL) => entries.get(new Request(request).url)?.clone(),
    put: async (request: RequestInfo | URL, response: Response) => void entries.set(new Request(request).url, response),
  };
};

const context = () => {
  const pending: Promise<unknown>[] = [];
  return { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), settle: () => Promise.all(pending) };
};

const visitor = { headers: { "cf-connecting-ip": "203.0.113.7" } };

describe("the site's Worker", () => {
  test("runs only for spot and collection pages, spot cards, city pages, connect links, the analytics proxy and pages with a Markdown twin", () => {
    expect(config.assets.run_worker_first).toEqual(["/spots/*", "/collections/*", "/cards/spots/*", "/cities", "/cities/*", "/sitemap-cities.xml", "/connect/*", `${analyticsPath}*`, ...Object.keys(markdownTwins)]);
  });

  test("a connect link offers the app by its own scheme, uncached, under the strict policy", async () => {
    const { env } = fakes({});
    const response = await createHandler()(new Request("https://openskatemap.app/connect/abcd-efgh"), env, context());
    const page = await response.text();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    expect(response.headers.get("content-security-policy")).not.toContain("script-src");
    expect(page).toContain('href="openskatemap://connect/ABCDEFGH"');
    expect(page).toContain('href="https://apps.apple.com/app/id6822363864"');
    expect(page).toContain("ABCD-EFGH");
    expect(await (await createHandler()(new Request("https://openskatemap.app/connect/<script>"), env, context())).text()).not.toContain("openskatemap://");
  });

  test("analytics go to PostHog through /ph without the visitor's cookies, with their IP for GeoIP", async () => {
    const { env } = fakes({});
    const sent: Request[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: Request) => (sent.push(input), new Response("ok"))) as typeof fetch;
    try {
      const handle = createHandler();
      await handle(new Request("https://openskatemap.app/ph/e/?compression=gzip", { method: "POST", body: "{}", headers: { cookie: "a=1", "cf-connecting-ip": "203.0.113.7" } }), env, context());
      await handle(new Request("https://openskatemap.app/ph/static/array.js"), env, context());
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(sent.map((request) => request.url)).toEqual(["https://us.i.posthog.com/e/?compression=gzip", "https://us-assets.i.posthog.com/static/array.js"]);
    expect(sent[0]?.headers.get("cookie")).toBeNull();
    expect(sent[0]?.headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(await sent[0]?.text()).toBe("{}");
  });

  test("a page with a Markdown twin answers Accept: text/markdown with it, HTML otherwise, varying on Accept", async () => {
    const { env } = fakes({});
    const handle = createHandler();
    const markdown = await handle(new Request("https://openskatemap.app/terms", { headers: { Accept: "text/markdown, text/html;q=0.9" } }), env, context());
    expect(await markdown.text()).toBe("asset /terms.md");
    expect(markdown.headers.get("vary")).toBe("Accept");
    for (const accept of ["text/html", "*/*", "text/markdown;q=0.5, text/html"]) {
      const html = await handle(new Request("https://openskatemap.app/", { headers: { Accept: accept } }), env, context());
      expect(await html.text()).toBe("asset /");
      expect(html.headers.get("vary")).toBe("Accept");
    }
    expect(await (await handle(new Request("https://openskatemap.app/favicon.ico", { headers: { Accept: "text/markdown" } }), env, context())).text()).toBe("asset /favicon.ico");
    const strict = { ...env, ASSETS: { fetch: async () => new Response("<html>", { headers: { "Content-Security-Policy": "default-src 'none'" } }) } };
    const home = await handle(new Request("https://openskatemap.app/"), strict, context());
    expect(home.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });

  test("a spot page shows the cover and reserves the share card for previews", async () => {
    const { env, apiCalls } = fakes({ [card.id]: card });
    const response = await createHandler()(new Request(`https://openskatemap.app/spots/${card.id}`, visitor), env, context());
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('<meta property="og:title" content="Southbank Undercroft on OpenSkateMap">');
    expect(html).toContain(
      '<meta property="og:description" content="Southbank Undercroft, a plaza skate spot in London. See photos and what\'s there to skate in OpenSkateMap.">',
    );
    expect(html).toContain(`<meta property="og:image" content="https://openskatemap.app/cards/spots/${card.id}/42-2.jpg">`);
    expect(html).toContain(`<meta property="og:url" content="https://openskatemap.app/spots/${card.id}">`);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain("<h1>Southbank Undercroft</h1>");
    const body = html.slice(html.indexOf("<body>"));
    expect(body).toContain("Plaza · London");
    expect(body).toContain('src="https://images.openskatemap.app/cdn-cgi/image/width=720,fit=cover,format=auto/photos/cover.jpg"');
    expect(body).toContain('width="1600" height="1200"');
    expect(body).not.toContain("/cards/spots/");
    expect(body).not.toContain("Get the pin");
    expect(body).not.toContain('id="map"');
    expect(body).toContain('href="https://apps.apple.com/app/id6822363864">Open in app</a>');
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    const policy = response.headers.get("content-security-policy");
    expect(policy).toContain("img-src 'self' data: https://images.openskatemap.app;");
    expect(policy).toContain("script-src 'self'; worker-src 'none';");
    expect(policy).not.toContain("unsafe-inline");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(apiCalls[0]?.headers.get("cf-connecting-ip")).toBe("203.0.113.7");
  });

  test("the banner and served script use only the shared path, even on fallback pages", async () => {
    const { env, apiCalls } = fakes({ [card.id]: { ...card, cover: null } });
    const handle = createHandler();
    for (const path of [`spots/${card.id}`, "spots/gone", "collections/list-1", "collections/list-1/map"]) {
      const response = await handle(new Request(`https://preview.example/${path}/?extra=ignored`), env, context());
      const html = await response.text();
      expect(html).toContain(`<meta name="apple-itunes-app" content="app-id=6822363864, app-argument=https://openskatemap.app/${path}">`);
      expect(html).toContain(`<script defer src="/open-in-app.js" data-app-url="openskatemap://${path}"></script>`);
      expect(response.headers.get("content-security-policy")).toBe(
        `default-src 'none'; style-src '${pageStylesheet.hash}'; img-src 'self' data:; script-src 'self'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      );
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
      if (path.startsWith("collections/")) expect(html).toContain("asset /collection");
    }
    expect(apiCalls).toHaveLength(2);
  });

  test("a spot without a cover shows only its details and keeps the default image policy", async () => {
    const { env } = fakes({ [card.id]: { ...card, cover: null } });
    const response = await createHandler()(new Request(`https://openskatemap.app/spots/${card.id}`), env, context());
    const html = await response.text();
    expect(html).toContain('<p class="meta">Plaza · London</p>');
    expect(html).toContain('id="open-in-app"');
    expect(html).not.toContain('class="pin"');
    expect(html).not.toContain('class="spot-cover"');
    expect(html).toContain(`<meta property="og:image" content="https://openskatemap.app/cards/spots/${card.id}/42-2.jpg">`);
    expect(response.headers.get("content-security-policy")).toContain("img-src 'self' data:;");
  });

  test("a name is escaped wherever it lands", async () => {
    const { env } = fakes({ x1: { ...card, id: "x1", title: '<script>alert("hi")</script> & Co' } });
    const html = await (await createHandler()(new Request("https://openskatemap.app/spots/x1"), env, context())).text();
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;hi&quot;)&lt;/script&gt; &amp; Co");
  });

  test("a query string shares the path's cache entry", async () => {
    const { env, apiCalls } = fakes({ [card.id]: card });
    const handle = createHandler({ cache: memoryCache() });
    for (const query of ["", "?a=1", "?a=2"]) {
      const ctx = context();
      await handle(new Request(`https://openskatemap.app/spots/${card.id}${query}`), env, ctx);
      await ctx.settle();
    }
    expect(apiCalls).toHaveLength(1);
  });

  test("a spot page links to its city's page when the API names the city's slug", async () => {
    const { env } = fakes({ [card.id]: { ...card, citySlug: "london" }, bare: { ...card, id: "bare", city: null, citySlug: null } });
    const html = await (await createHandler()(new Request(`https://openskatemap.app/spots/${card.id}`), env, context())).text();
    expect(html).toContain('href="/cities/london">More spots in London<');
    const bare = await (await createHandler()(new Request("https://openskatemap.app/spots/bare"), env, context())).text();
    expect(bare).not.toContain("/cities/");
    expect(bare).toContain('content="Southbank Undercroft, a plaza skate spot. See photos');
  });

  test("an unknown or removed spot gets the generic page; an API failure too, but it isn't kept", async () => {
    const { env } = fakes({ broken: "error" });
    const cache = memoryCache();
    const handle = createHandler({ cache });
    const unknown = await handle(new Request("https://openskatemap.app/spots/gone"), env, context());
    expect(await unknown.text()).toContain("asset /spot");
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("cache-control")).toBe("public, max-age=300");
    const ctx = context();
    const failed = await handle(new Request("https://openskatemap.app/spots/broken"), env, ctx);
    await ctx.settle();
    const fallback = await failed.text();
    expect(fallback).toContain("asset /spot");
    expect(fallback).toContain('data-app-url="openskatemap://spots/broken"');
    expect(failed.status).toBe(200);
    expect(failed.headers.get("cache-control")).toBe("public, max-age=0");
    expect(cache.entries.has("https://openskatemap.app/spots/broken")).toBe(false);
  });

  test("a card whose cover can't be fetched is served but not kept", async () => {
    const { env } = fakes({ [card.id]: card });
    const cache = memoryCache();
    const handle = createHandler({ cache, fetchPhoto: async () => { throw new DOMException("timed out", "TimeoutError"); } });
    const ctx = context();
    const response = await handle(new Request(`https://openskatemap.app${cardImagePath(card)}`), env, ctx);
    await ctx.settle();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(cache.entries.size).toBe(0);
  });

  test("a card is the base, the cover cropped to the tile, the frame that rounds it, the pill, then the text, and cached", async () => {
    const { env, draws, texts, outputs, apiCalls, named } = fakes({ [card.id]: card });
    const photos: string[] = [];
    const cache = memoryCache();
    const handle = createHandler({ cache, fetchPhoto: async (url) => (photos.push(url), named(new Response("cover"), "cover")) });
    const ctx = context();
    const response = await handle(new Request(`https://openskatemap.app${cardImagePath(card)}`), env, ctx);
    await ctx.settle();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(photos).toEqual(["https://images.openskatemap.app/photos/cover.jpg"]);
    expect(outputs).toEqual(["/cards/spot/base.jpg"]);
    const { cover } = spotCardTile;
    const layout = layOutSpotCard({ name: card.title, kind: card.kind, city: card.city });
    expect(draws.filter((draw) => draw.kind === "image").map(({ label, transforms, options }) => ({ label, transforms, options }))).toEqual([
      { label: "cover", transforms: [{ width: cover.size, height: cover.size, fit: "cover", gravity: "auto" }], options: { left: cover.left, top: cover.top } },
      { label: "/cards/spot/frame.png", transforms: [], options: { left: spotCardTile.left, top: spotCardTile.top } },
      { label: "/cards/spot/pill.png", transforms: [], options: layout.pill },
    ]);
    const kinds = draws.map((draw) => draw.kind);
    expect(kinds.indexOf("text")).toBeGreaterThan(kinds.lastIndexOf("image"));
    expect(texts.map((text) => [text.content, text.options.color])).toEqual([
      ["Southbank", "#000000"],
      ["Undercroft", "#000000"],
      ["Plaza · London", "#555555"],
    ]);
    expect(new Set(texts.map((text) => text.options.font.url))).toEqual(
      new Set(["https://openskatemap.app/fonts/InterDisplay-Bold.ttf", "https://openskatemap.app/fonts/InterDisplay-Regular.ttf"]),
    );
    await handle(new Request(`https://openskatemap.app${cardImagePath(card)}`), env, context());
    expect(apiCalls).toHaveLength(1);
  });

  test("a card draws with the fonts its own deployment serves", async () => {
    const { env, texts } = fakes({ [card.id]: card });
    await createHandler({ fetchPhoto: async () => new Response("cover") })(new Request(`https://preview.example.workers.dev${cardImagePath(card)}`), env, context());
    expect(texts.every((text) => text.options.font.url.startsWith("https://preview.example.workers.dev/fonts/"))).toBe(true);
  });

  test("an old card URL points at the spot's current card, an old design's too; a removed spot's card is gone", async () => {
    const { env } = fakes({ [card.id]: card });
    for (const old of [`/cards/spots/${card.id}/41-2.jpg`, `/cards/spots/${card.id}/42-1.jpg`]) {
      const response = await createHandler()(new Request(`https://openskatemap.app${old}`), env, context());
      expect(response.status).toBe(301);
      expect(response.headers.get("location")).toBe(cardImagePath(card));
    }
    const gone = await createHandler()(new Request("https://openskatemap.app/cards/spots/gone/3-2.jpg"), env, context());
    expect(gone.status).toBe(404);
  });

  test("a spot without a cover gets its kind's empty tile in the cover's place, rounded by the same frame", async () => {
    const bare = { ...card, id: "bare", cover: null, city: null };
    const { env, draws } = fakes({ bare });
    const photos: string[] = [];
    const response = await createHandler({ fetchPhoto: async (url) => (photos.push(url), new Response("cover")) })(
      new Request(`https://openskatemap.app${cardImagePath(bare)}`),
      env,
      context(),
    );
    expect(response.status).toBe(200);
    expect(photos).toEqual([]);
    const { cover } = spotCardTile;
    expect(draws.filter((draw) => draw.kind === "image").map(({ label, transforms, options }) => ({ label, transforms, options }))).toEqual([
      { label: "/cards/spot/empty-plaza.png", transforms: [], options: { left: cover.left, top: cover.top } },
      { label: "/cards/spot/frame.png", transforms: [], options: { left: spotCardTile.left, top: spotCardTile.top } },
      { label: "/cards/spot/pill.png", transforms: [], options: layOutSpotCard({ name: bare.title, kind: bare.kind, city: bare.city }).pill },
    ]);
    expect(draws.filter((draw) => draw.kind === "text").at(-1)?.label).toBe("text:Plaza");
  });

  test("a city page opens on a spot's photo, lists every spot the same way, links each, and can be indexed", async () => {
    const { env, apiCalls } = fakes({}, { guides: [guide] });
    const response = await createHandler()(new Request("https://openskatemap.app/cities/london", visitor), env, context());
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBeNull();
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("img-src 'self' data: blob: https://images.openskatemap.app; script-src 'self'; worker-src 'self'; connect-src 'self' https://tiles.openfreemap.org;");
    expect(policy).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(html).toMatch(/<p class="back"><a href="\/cities"><svg.*?<\/svg><span>Cities<\/span><\/a><\/p>\n<header class="cover art">\n<img src="\/art\/london\/1\.webp" width="360" height="360" alt="">/);
    expect(html).toContain('<p class="meta">2 spots · United Kingdom</p>');
    expect(html).toContain('</div>\n<div class="map" id="map" data-pins="/cities/london/pins.json"></div>\n</body>');
    expect(html).toContain('<link rel="modulepreload" href="/maps/maplibre-gl.mjs">');
    expect(html).toContain('<script type="module" src="/maps/city-map.js"></script>');
    expect(html).toContain("<title>London Skate Spots: Street Spots Map | OpenSkateMap</title>");
    expect(html).toContain('<link rel="canonical" href="https://openskatemap.app/cities/london">');
    expect(html).toContain("<h1><span>Skate spots in</span> London</h1>");
    expect(html).not.toContain('name="robots"');
    expect(html).toContain(`<a href="/spots/${card.id}"><img class="thumb" src="https://images.openskatemap.app/cdn-cgi/image/width=96,fit=cover,format=auto/photos/cover.jpg"`);
    expect(html).toMatch(/<a href="\/spots\/bare"><span class="thumb" data-kind="street"><svg/);
    expect(html).toContain("<span>Plaza · ledges, banks</span>");
    expect(html).toContain("Stockwell &lt;Bench&gt;");
    expect(html.indexOf("Southbank Undercroft")).toBeLessThan(html.indexOf("Stockwell"));
    expect(html).toContain('content="https://images.openskatemap.app/cdn-cgi/image/width=1200,height=630,fit=cover,format=jpeg/photos/cover.jpg"');
    const jsonLd = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1] ?? "null");
    expect(jsonLd).toMatchObject({ "@type": "ItemList", numberOfItems: 2 });
    expect(jsonLd.itemListElement[1]).toEqual({ "@type": "ListItem", position: 2, name: "Stockwell <Bench>", url: "https://openskatemap.app/spots/bare" });
    expect(html).not.toContain("<Bench>");
    expect(apiCalls[0]?.headers.get("cf-connecting-ip")).toBe("203.0.113.7");
  });

  test("a city with an artwork opens on its name among the things it's known for; one without any photo, on its title alone", async () => {
    const bare = { ...guide, slug: "oslo", name: "Oslo", spots: guide.spots.filter((spot) => !spot.cover) };
    const { env } = fakes({}, { guides: [{ ...guide, slug: "istanbul", name: "Istanbul" }, { ...guide, slug: "bergen", name: "Bergen" }, bare] });
    const withPhoto = await (await createHandler()(new Request("https://openskatemap.app/cities/bergen"), env, context())).text();
    expect(withPhoto).toMatch(/<header class="cover">\n<img src="[^"]*width=720[^"]*photos\/cover\.jpg" width="720" height="540" fetchpriority="high" alt="Southbank Undercroft">/);
    const drawn = await (await createHandler()(new Request("https://openskatemap.app/cities/istanbul"), env, context())).text();
    expect(drawn).toContain('<header class="cover art">\n<img src="/art/istanbul/1.webp" width="360" height="360" alt="">');
    expect(drawn.match(/<img src="\/art\/istanbul\/\d\.webp"/g)).toHaveLength(6);
    expect(drawn).toContain("<h1><span>Skate spots in</span> Istanbul</h1>");
    const plain = await (await createHandler()(new Request("https://openskatemap.app/cities/oslo"), env, context())).text();
    expect(plain).not.toContain('class="cover');
    expect(plain).toContain("<h1>Skate spots in Oslo</h1>");
  });

  test("the map's pins are GeoJSON with every URL made by the Worker; a city's, or every public spot's", async () => {
    const { env, apiCalls } = fakes({}, { guides: [guide] });
    const city = await createHandler()(new Request("https://openskatemap.app/cities/london/pins.json"), env, context());
    const pins = (await city.json()) as Pins;
    expect(city.headers.get("x-robots-tag")).toBe("noindex");
    expect(pins.features[0]).toEqual({
      type: "Feature",
      geometry: { type: "Point", coordinates: [-0.1167, 51.5065] },
      properties: {
        id: card.id,
        title: "Southbank Undercroft",
        meta: "Plaza · ledges, banks",
        pin: "https://images.openskatemap.app/cdn-cgi/image/width=96,fit=cover,format=auto/photos/cover.jpg",
        photo: "https://images.openskatemap.app/cdn-cgi/image/width=720,fit=cover,format=auto/photos/cover.jpg",
        kind: "plaza",
      },
    });
    expect(pins.features[1]?.properties).toMatchObject({ pin: null, photo: null, meta: "Street", kind: "street" });
    const every = (await (await createHandler()(new Request("https://openskatemap.app/cities/pins.json"), env, context())).json()) as Pins;
    expect(every.features).toHaveLength(2);
    expect(apiCalls.map((request) => new URL(request.url).pathname)).toEqual(["/v1/city-guides/london", "/v1/spot-pins"]);
    expect((await createHandler()(new Request("https://openskatemap.app/cities/atlantis/pins.json"), env, context())).status).toBe(404);
  });

  test("an unknown city is a 404; a trailing slash goes to the page's one address", async () => {
    const { env } = fakes({}, { guides: [guide] });
    const unknown = await createHandler()(new Request("https://openskatemap.app/cities/atlantis"), env, context());
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toBe("asset /404");
    for (const [from, to] of [["/cities/london/", "/cities/london"], ["/cities/", "/cities"]] as const) {
      const moved = await createHandler()(new Request(`https://openskatemap.app${from}`), env, context());
      expect(moved.status).toBe(301);
      expect(moved.headers.get("location")).toBe(to);
    }
  });

  test("the cities index and sitemap list every city with public spots; a failure isn't kept", async () => {
    const cities: CityGuideSummary[] = [{ slug: "london", name: "London", countryCode: "GB", spotCount: 2 }, { slug: "paris", name: "Paris", countryCode: "FR", spotCount: 1 }];
    const { env } = fakes({}, { cities });
    const index = await (await createHandler()(new Request("https://openskatemap.app/cities"), env, context())).text();
    expect(index).toContain('href="https://apps.apple.com/app/id6822363864"');
    expect(index).toContain('name="apple-itunes-app" content="app-id=6822363864"');
    expect(index).toContain('<a href="/cities/london"><b>London</b><span>United Kingdom · 2 spots</span></a>');
    expect(index).toContain("<span>France · 1 spot</span>");
    const sitemap = await createHandler()(new Request("https://openskatemap.app/sitemap-cities.xml"), env, context());
    expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect([...(await sitemap.text()).matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1])).toEqual([
      "https://openskatemap.app/cities",
      "https://openskatemap.app/cities/london",
      "https://openskatemap.app/cities/paris",
    ]);
    const cache = memoryCache();
    const ctx = context();
    const failed = await createHandler({ cache })(new Request("https://openskatemap.app/cities"), fakes({}, { cities: "error" }).env, ctx);
    await ctx.settle();
    expect(failed.status).toBe(503);
    expect(cache.entries.size).toBe(0);
  });

  test("only GET and HEAD; a HEAD has no body", async () => {
    const { env } = fakes({ [card.id]: card });
    const post = await createHandler()(new Request(`https://openskatemap.app/spots/${card.id}`, { method: "POST" }), env, context());
    expect(post.status).toBe(405);
    const head = await createHandler()(new Request(`https://openskatemap.app/spots/${card.id}`, { method: "HEAD" }), env, context());
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });
});

describe("API uptime check", () => {
  const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

  test("passes when the API and its database answer", async () => {
    await checkAPIHealth(answer(200, { ok: true, data: { status: "ok", database: "ok" } }));
  });

  test("throws when the API is down or its database isn't", async () => {
    await expect(checkAPIHealth(answer(503, { ok: false }))).rejects.toThrow("API health check failed with 503");
    await expect(checkAPIHealth(answer(200, { ok: true, data: { status: "ok", database: "down" } }))).rejects.toThrow();
  });
});
