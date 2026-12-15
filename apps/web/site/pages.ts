import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import sharp from "sharp";
import { homePage } from "../src/cities.ts";
import { citySitemapPath } from "../src/city-routes.ts";
import { cardAlt, sharedCard, spotCardPartFiles, spotShareCard } from "./cards.ts";
import { cardFonts } from "./fonts.ts";
import { appStoreLink, homePolicy, layout, mapWorkerPolicy, securityHeaders } from "./layout.ts";
import { documents } from "./documents.ts";
import { faqs, features, home as homeCopy, iconFile, screenFile, screens, screenWidths } from "./home.ts";
import { contactText, site } from "./site.ts";

const contentDirectory = path.join(import.meta.dirname, "../content");
const fontDirectory = path.join(import.meta.dirname, "../fonts");
const assetDirectory = path.join(import.meta.dirname, "assets");
const publicDirectory = path.join(import.meta.dirname, "public");

/** The map behind the pages: our module, and MapLibre's module, worker and stylesheet beside it, all from our own origin. */
export const mapFiles = { script: "maps/city-map.js", analytics: "maps/analytics.js", library: "maps/maplibre-gl.mjs", worker: "maps/maplibre-gl-worker.mjs", stylesheet: "maps/maplibre-gl.css" } as const;

async function script(entry: string) {
  const built = await Bun.build({ entrypoints: [path.join(import.meta.dirname, "../map", entry)], target: "browser", format: "esm", minify: true });
  const [output] = built.outputs;
  if (!built.success || !output || built.outputs.length !== 1) throw new AggregateError(built.logs, `${entry} didn't build`);
  return output.text();
}

async function mapAssets() {
  const library = (file: string) => readFile(fileURLToPath(import.meta.resolve(`maplibre-gl/dist/${file}`)));
  return {
    [mapFiles.script]: await script("city-map.ts"),
    [mapFiles.analytics]: await script("analytics.ts"),
    [mapFiles.library]: new Uint8Array(await library("maplibre-gl.mjs")),
    [mapFiles.worker]: new Uint8Array(await library("maplibre-gl-worker.mjs")),
    [mapFiles.stylesheet]: new Uint8Array(await library("maplibre-gl.css")),
  };
}

async function media() {
  const webp = async (file: string, width: number) => new Uint8Array(await sharp(path.join(assetDirectory, file)).resize({ width }).webp({ quality: 78 }).toBuffer());
  const shots = await Promise.all(screens.flatMap(({ name }) => screenWidths.map(async (width) => [screenFile(name, width), await webp(`screens/${name}.png`, width)] as const)));
  return Object.fromEntries([...shots, [iconFile, await webp("icons/simple.png", 96)] as const]);
}

const urlset = (tag: "urlset" | "sitemapindex", item: "url" | "sitemap", urls: readonly string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<${tag} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((url) => `<${item}><loc>${url}</loc></${item}>`).join("\n")}
</${tag}>
`;

const headerLines = (headers: Record<string, string>) =>
  Object.entries(headers)
    .map(([name, value]) => `  ${name}: ${value}`)
    .join("\n");

export async function documentMarkdown(slug: string, contact: string = site.contact) {
  const source = await readFile(path.join(contentDirectory, `${slug}.md`), "utf8");
  return source.replaceAll("{{contact}}", contactText(contact));
}

const contentSignal = "search=yes, ai-input=yes, ai-train=yes";
const aiCrawlers = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-User", "Claude-SearchBot", "PerplexityBot", "Perplexity-User", "Google-Extended", "Applebot-Extended", "CCBot"];
const robots = `# Content Signals (https://contentsignals.org/): search builds an index, ai-input answers in real time, ai-train trains models.
User-agent: *
Content-Signal: ${contentSignal}
Allow: /

${aiCrawlers.map((crawler) => `User-agent: ${crawler}`).join("\n")}
Content-Signal: ${contentSignal}
Allow: /

Sitemap: ${site.origin}/sitemap-index.xml
`;

export async function buildPages(directory: string, options: { contact?: string } = {}) {
  const contact = options.contact ?? site.contact;
  await mkdir(path.join(directory, "media"), { recursive: true });
  await rm(path.join(directory, "cards"), { recursive: true, force: true });
  await mkdir(path.join(directory, "cards/spot"), { recursive: true });
  await mkdir(path.join(directory, "fonts"), { recursive: true });
  await mkdir(path.join(directory, "maps"), { recursive: true });
  const [home, spot, texts, spotCardParts] = await Promise.all([
    sharedCard("home", `${site.name}: All over town. The street spots in your city on one map, with photo pins and curators' notes.`),
    sharedCard(spotShareCard.name, cardAlt(spotShareCard)),
    Promise.all(documents.map(async (document) => ({ ...document, card: await sharedCard(document.slug, cardAlt(document)) }))),
    Promise.all(spotCardPartFiles.map(async ({ part, source }) => [part, new Uint8Array(await readFile(source))] as const)),
  ]);
  // One text for agents: llms.txt, and the home page's Markdown twin.
  const llms = `# ${site.name}

> ${homeCopy.description}

- [Download on the App Store](${site.appStore})
- [Source code on GitHub](${site.github})
- [Skate spots by city](${site.origin}/cities)

## Pages

${documents.map((document) => `- [${document.title}](${site.origin}/${document.slug}.md): ${document.description}`).join("\n")}

## Questions

${faqs.map((faq) => `### ${faq.question}\n\n${faq.answer}${faq.link ? ` [${faq.link.text}](${new URL(faq.link.path, site.origin).href}).` : ""}`).join("\n\n")}
`;
  const files: Record<string, string | Uint8Array> = {
    "index.html": homePage(home),
    "sitemap-index.xml": urlset("sitemapindex", "sitemap", [`${site.origin}/sitemap-0.xml`, `${site.origin}${citySitemapPath}`]),
    "sitemap-0.xml": urlset("urlset", "url", [`${site.origin}/`, ...documents.map(({ slug }) => `${site.origin}/${slug}`)]),
    "llms.txt": llms,
    "index.md": `${llms}
## What it does

${features.map(({ title, text }) => `- **${title}** ${text}`).join("\n")}
`,
    "robots.txt": robots,
    "open-in-app.js": await readFile(path.join(import.meta.dirname, "open-in-app.js"), "utf8"),
    "spot.html": layout({
      title: `A spot on ${site.name}`,
      description: "A skate spot shared from OpenSkateMap.",
      card: spot,
      noindex: true,
      body: `<h1>A spot on ${site.name}</h1>
<p class="lede">Spots are shared with skaters signed in to ${site.name}. Open this link on an iPhone with the app to see it.</p>
<p>${appStoreLink}</p>`,
    }),
    "collection.html": layout({
      title: `A collection on ${site.name}`,
      description: "A collection of skate spots shared from OpenSkateMap.",
      card: spot,
      noindex: true,
      body: `<h1>A collection on ${site.name}</h1>
<p class="lede">Collections are shared with skaters signed in to ${site.name}. Open this link on an iPhone with the app to see it.</p>
<p>${appStoreLink}</p>`,
    }),
    "apple-app-site-association.json": `${JSON.stringify(
      {
        applinks: {
          details: [
            {
              appIDs: site.appIDs,
              components: [
                { "/": "/spots/*", comment: "A spot opens in the app" },
                { "/": "/collections/*", comment: "A collection opens in the app" },
                { "/": "/connect/*", comment: "Approving an AI agent's connection opens in the app" },
              ],
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
    // Served by path: Apple fetches the association file without an extension.
    // Permanent, so search engines keep one address per page; the assets' own html_handling redirects answer 307.
    _redirects: `/.well-known/apple-app-site-association /apple-app-site-association.json 200
/collections/* /collection 200
/index.html / 301
${documents.flatMap(({ slug }) => [`/${slug}/ /${slug} 301`, `/${slug}.html /${slug} 301`]).join("\n")}
`,
    "404.html": layout({
      title: `Not found · ${site.name}`,
      description: "This page doesn't exist.",
      card: home,
      body: `<h1>Nothing here</h1>\n<p><a href="/">Back to ${site.name}</a></p>`,
    }),
    _headers: `/*
${headerLines(securityHeaders())}
  Content-Signal: ${contentSignal}
  Link: </llms.txt>; rel="describedby"; type="text/markdown"
  Link: </sitemap-index.xml>; rel="sitemap"; type="application/xml"
/llms.txt
  Content-Type: text/plain; charset=utf-8
/*.md
  Content-Type: text/markdown; charset=utf-8
/
  ! Content-Security-Policy
${headerLines({ "Content-Security-Policy": securityHeaders(homePolicy)["Content-Security-Policy"] })}
/collections/*
  X-Robots-Tag: noindex
/media/*
  Cache-Control: public, max-age=86400
/cards/*
  Cache-Control: public, max-age=31536000, immutable
/cards/spot/*
  ! Cache-Control
  Cache-Control: public, max-age=604800
/maps/*
  Cache-Control: public, max-age=3600
/${mapFiles.worker}
  ! Content-Security-Policy
  Content-Security-Policy: ${mapWorkerPolicy}
/favicon.ico
  Cache-Control: public, max-age=86400
/favicon.png
  Cache-Control: public, max-age=86400
/apple-touch-icon.png
  Cache-Control: public, max-age=86400
/fonts/*
  Cache-Control: public, max-age=604800
`,
    ...Object.fromEntries(spotCardParts),
    ...(await mapAssets()),
    ...(await media()),
  };
  for (const card of [home, spot, ...texts.map((document) => document.card)]) {
    files[card.file] = card.bytes;
  }
  for (const file of [...Object.values(cardFonts), "OFL.txt"]) {
    await copyFile(path.join(fontDirectory, file), path.join(directory, "fonts", file));
  }
  for (const { slug, title, description, card } of texts) {
    const markdown = await documentMarkdown(slug, contact);
    files[`${slug}.md`] = markdown;
    files[`${slug}.html`] = layout({
      title: `${title} · ${site.name}`,
      description,
      body: await marked.parse(markdown),
      card,
      url: `${site.origin}/${slug}`,
      markdownTwin: `/${slug}.md`,
    });
  }
  const icons = await readdir(publicDirectory);
  await Promise.all(icons.map((file) => copyFile(path.join(publicDirectory, file), path.join(directory, file))));
  await Promise.all(Object.entries(files).map(([name, text]) => writeFile(path.join(directory, name), text)));
  return [...Object.keys(files), ...icons, ...[...Object.values(cardFonts), "OFL.txt"].map((file) => `fonts/${file}`)];
}
