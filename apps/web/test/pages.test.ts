import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { pageStylesheet } from "../site/layout.ts";
import { buildPages, documentMarkdown } from "../site/pages.ts";
import { faqs, features, home } from "../site/home.ts";
import { imageSize } from "./image-size.ts";

async function build(contact?: string) {
  const directory = await mkdtemp(path.join(tmpdir(), "openskatemap-pages-"));
  const files = await buildPages(directory, contact === undefined ? {} : { contact });
  const read = (name: string) => readFile(path.join(directory, name), "utf8");
  return { directory, files, read };
}

describe("buildPages", () => {
  test("writes the landing page, the legal texts, support and the agents page with their markdown twins, the 404 page, the cards and the headers", async () => {
    const { directory, files } = await build();
    const cards = files.filter((file) => file.startsWith("cards/") && !file.startsWith("cards/spot/"));
    expect(cards.map((file) => file.replace(/\.[0-9a-f]{10}\.jpg$/, "")).sort()).toEqual(
      ["cards/agents", "cards/home", "cards/privacy", "cards/spot", "cards/support", "cards/terms"],
    );
    expect(files.filter((file) => file.startsWith("cards/spot/")).sort()).toEqual([
      "cards/spot/base.jpg",
      "cards/spot/empty-diy.png",
      "cards/spot/empty-park.png",
      "cards/spot/empty-plaza.png",
      "cards/spot/empty-street.png",
      "cards/spot/frame.png",
      "cards/spot/pill.png",
    ]);
    expect(files.filter((file) => !file.startsWith("cards/")).sort()).toEqual(
      [
        "fonts/InterDisplay-Bold.ttf",
        "fonts/InterDisplay-Regular.ttf",
        "fonts/OFL.txt",
        "maps/analytics.js",
        "maps/city-map.js",
        "maps/maplibre-gl.css",
        "maps/maplibre-gl.mjs",
        "maps/maplibre-gl-worker.mjs",
        ...["collection", "discover", "new-spot", "review", "spot"].flatMap((screen) => [`media/${screen}-276.webp`, `media/${screen}-552.webp`]),
        "media/icon-96.webp",
        "apple-touch-icon.png",
        "favicon.ico",
        "favicon.png",
        "sitemap-0.xml",
        "sitemap-index.xml",
        "404.html",
        "_headers",
        "agents.html",
        "agents.md",
        "_redirects",
        "apple-app-site-association.json",
        "collection.html",
        "index.html",
        "index.md",
        "llms.txt",
        "open-in-app.js",
        "robots.txt",
        "privacy.html",
        "privacy.md",
        "spot.html",
        "support.html",
        "support.md",
        "terms.html",
        "terms.md",
      ].sort(),
    );
    await rm(directory, { recursive: true });
  });

  test("a markdown twin is the text its page renders, with the contact filled in", async () => {
    const { directory, read } = await build("hello@example.com");
    for (const slug of ["privacy", "terms", "support", "agents"]) {
      const markdown = await read(`${slug}.md`);
      expect(markdown).toBe(await documentMarkdown(slug, "hello@example.com"));
      expect(markdown).not.toContain("{{");
      expect(markdown).toContain("[hello@example.com](mailto:hello@example.com)");
      expect(await read(`${slug}.html`)).toContain('href="mailto:hello@example.com"');
    }
    await rm(directory, { recursive: true });
  });

  test("by default the texts name the real contact address", async () => {
    const { directory, read } = await build();
    expect(await read("privacy.md")).toContain("[hey@openskatemap.app](mailto:hey@openskatemap.app)");
    await rm(directory, { recursive: true });
  });

  test("every page links to both legal texts, which the app opens by these paths", async () => {
    const { directory, read } = await build();
    for (const page of ["index.html", "privacy.html", "terms.html", "404.html"]) {
      const html = await read(page);
      expect(html).toContain('href="/terms"');
      expect(html).toContain('href="/privacy"');
    }
    expect(await read("privacy.html")).toContain('<link rel="alternate" type="text/markdown" href="/privacy.md">');
    await rm(directory, { recursive: true });
  });

  test("spot and collection links open in both iOS apps and fall back to the App Store without scripts", async () => {
    const { directory, read } = await build();
    const association = JSON.parse(await read("apple-app-site-association.json"));
    expect(association.applinks.details[0].appIDs).toEqual([
      "MD55Y22MQS.com.ertembiyik.openskatemap",
      "MD55Y22MQS.com.ertembiyik.openskatemap.dev",
    ]);
    expect(association.applinks.details[0].components).toEqual([
      { "/": "/spots/*", comment: "A spot opens in the app" },
      { "/": "/collections/*", comment: "A collection opens in the app" },
      { "/": "/connect/*", comment: "Approving an AI agent's connection opens in the app" },
    ]);
    const redirects = await read("_redirects");
    expect(redirects).toContain("/.well-known/apple-app-site-association /apple-app-site-association.json 200");
    expect(redirects).toBe(
      [
        "/.well-known/apple-app-site-association /apple-app-site-association.json 200",
        "/collections/* /collection 200",
        "/index.html / 301",
        ...["privacy", "terms", "support", "agents"].flatMap((slug) => [`/${slug}/ /${slug} 301`, `/${slug}.html /${slug} 301`]),
        "",
      ].join("\n"),
    );
    expect(await read("spot.html")).toContain("<h1>A spot on OpenSkateMap</h1>");
    for (const name of ["spot.html", "collection.html"]) {
      const html = await read(name);
      expect(html).toContain('href="https://apps.apple.com/app/id6822363864">Open in app</a>');
      expect(html).not.toContain("Coming to the App Store soon");
    }
    await rm(directory, { recursive: true });
  });

  test("every page shares as a large card: an absolute, fingerprinted 1.91:1 JPEG small enough for WhatsApp, sized as its tags say", async () => {
    const { directory, read } = await build();
    const pages = { "index.html": "home", "privacy.html": "privacy", "terms.html": "terms", "support.html": "support", "agents.html": "agents", "spot.html": "spot", "404.html": "home" };
    for (const [page, card] of Object.entries(pages)) {
      const html = await read(page);
      const image = html.match(/<meta property="og:image" content="https:\/\/openskatemap\.app\/(cards\/[^"]+)">/)?.[1];
      expect(image).toMatch(new RegExp(`^cards/${card}\\.[0-9a-f]{10}\\.jpg$`));
      const file = path.join(directory, image ?? "");
      expect((await readFile(file)).length).toBeLessThan(300_000);
      const { width, height } = await imageSize(file);
      expect(width / height).toBeCloseTo(1200 / 630, 2);
      expect(html).toContain(`<meta property="og:image:width" content="${width}">`);
      expect(html).toContain(`<meta property="og:image:height" content="${height}">`);
      expect(html).toContain('<meta property="og:image:alt" content="OpenSkateMap: ');
      expect(html).toContain('<meta property="og:site_name" content="OpenSkateMap">');
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    }
    expect(await read("index.html")).toContain('<meta property="og:url" content="https://openskatemap.app/">');
    expect(await read("privacy.html")).toContain('<meta property="og:url" content="https://openskatemap.app/privacy">');
    expect(await read("_headers")).toContain("/cards/*\n  Cache-Control: public, max-age=31536000, immutable");
    await rm(directory, { recursive: true });
  });

  test("a spot link's card and tags name no spot, and every spot link keeps its own address", async () => {
    const { directory, read } = await build();
    const html = await read("spot.html");
    expect(html).not.toContain("og:url");
    expect(html).toContain('<meta property="og:title" content="A spot on OpenSkateMap">');
    expect(html).toContain('content="OpenSkateMap: A skater sent you a spot. Open the link on an iPhone with OpenSkateMap."');
    await rm(directory, { recursive: true });
  });

  test("markdown is served as markdown, no page allows inline code, and only the home page's policy allows the map", async () => {
    const { directory, read } = await build();
    const headers = await read("_headers");
    expect(headers).toContain("/*.md\n  Content-Type: text/markdown; charset=utf-8");
    expect(headers).toContain("default-src 'none'");
    const [everyPage = "", home = ""] = headers.split("\n/\n");
    expect(everyPage).not.toContain("script-src");
    expect(home).toStartWith("  ! Content-Security-Policy\n  Content-Security-Policy: default-src 'none'; style-src ");
    expect(home.split("\n")[1]).toContain("img-src 'self' data: blob: https://images.openskatemap.app; script-src 'self'; worker-src 'self'; connect-src 'self' https://tiles.openfreemap.org;");
    expect(headers).not.toContain("unsafe-inline");
    expect(headers).toContain("/collections/*\n  X-Robots-Tag: noindex");
    expect(await read("spot.html")).toContain('<meta name="robots" content="noindex">');
    await rm(directory, { recursive: true });
  });

  test("the agents' text and the home page's twin answer every landing question, with absolute links", async () => {
    const { directory, read } = await build();
    for (const file of ["llms.txt", "index.md"]) {
      const text = await read(file);
      expect(text).toContain("https://apps.apple.com/app/id6822363864");
      for (const faq of faqs) expect(text).toContain(`### ${faq.question}\n\n${faq.answer}`);
      expect(text).toContain("[See every city](https://openskatemap.app/cities).");
      expect(text).not.toContain("\u2014");
    }
    const html = await read("index.html");
    expect(html).toContain(`<meta name="twitter:title" content="${home.title}">`);
    expect(html).toContain('<meta property="og:locale" content="en_US">');
    expect(html).toMatch(/<meta name="twitter:image" content="https:\/\/openskatemap\.app\/cards\/home\.[0-9a-f]{10}\.jpg">/);
    await rm(directory, { recursive: true });
  });

  test("the home page is the map with the headline, the app's screens, what it does and every question, for search engines too", async () => {
    const { directory, read } = await build();
    const html = await read("index.html");
    expect(html).toContain(`<title>${home.title}</title>`);
    expect(html).toContain('<link rel="canonical" href="https://openskatemap.app/">');
    expect(html).toContain('<link rel="alternate" type="text/markdown" href="/index.md">');
    expect(html).toContain('<div class="map" id="map" data-pins="/cities/pins.json"></div>');
    expect(html).toContain("<h1>All over town</h1>");
    expect(html).toContain("<!-- cities -->");
    expect(html).toContain('src="/media/spot-276.webp" srcset="/media/spot-276.webp 1x, /media/spot-552.webp 2x" width="138" height="300"');
    expect(html).toContain('<script type="module" src="/maps/analytics.js"></script>');
    expect(html).not.toContain('name="robots"');
    for (const faq of faqs) expect(html).toContain(`<summary>${faq.question}</summary><p>${faq.answer}`);
    const jsonLd = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1] ?? "null");
    expect(jsonLd["@graph"].map((node: { "@type": string }) => node["@type"])).toEqual(["WebSite", "MobileApplication", "FAQPage"]);
    expect(jsonLd["@graph"][1].screenshot).toContain("https://openskatemap.app/media/spot-552.webp");
    expect(jsonLd["@graph"][2].mainEntity).toHaveLength(faqs.length);
    const twin = await read("index.md");
    for (const { title, text } of features) expect(twin).toContain(`- **${title}** ${text}`);
    await rm(directory, { recursive: true });
  });

  test("the sitemap index names the pages' sitemap and the cities' one", async () => {
    const { directory, read } = await build();
    expect(await read("sitemap-index.xml")).toContain("<sitemap><loc>https://openskatemap.app/sitemap-0.xml</loc></sitemap>\n<sitemap><loc>https://openskatemap.app/sitemap-cities.xml</loc></sitemap>");
    const pages = await read("sitemap-0.xml");
    for (const page of ["", "privacy", "terms", "support", "agents"]) expect(pages).toContain(`<url><loc>https://openskatemap.app/${page}</loc></url>`);
    expect(await read("robots.txt")).toContain("Sitemap: https://openskatemap.app/sitemap-index.xml");
    await rm(directory, { recursive: true });
  });

  test("the map's worker has its own policy, which only fetches tiles, and the map files aren't cached for good", async () => {
    const { directory, read } = await build();
    const headers = await read("_headers");
    expect(headers).toContain("/maps/maplibre-gl-worker.mjs\n  ! Content-Security-Policy\n  Content-Security-Policy: default-src 'none'; connect-src https://tiles.openfreemap.org\n");
    expect(headers).toContain("/maps/*\n  Cache-Control: public, max-age=3600");
    expect(await read("maps/city-map.js")).toContain("tiles.openfreemap.org/styles/");
    await rm(directory, { recursive: true });
  });

  test("the inlined page stylesheet matches the hash its policy allows", () => {
    expect(pageStylesheet.hash).toBe(`sha256-${createHash("sha256").update(pageStylesheet.text).digest("base64")}`);
  });
});
