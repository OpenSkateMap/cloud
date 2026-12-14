import { darkPinStyles, pinCardStyles, pinStyles } from "../map/pin-styles.ts";
import { site } from "./site.ts";

export type ShareImage = { url: string; alt: string; width?: number; height?: number };

export const shareImageSize = { width: 1200, height: 630 } as const;

const tiles = "https://tiles.openfreemap.org";

/** The map's worker is a module of its own, so it carries its own policy: it only fetches tiles and glyphs. */
export const mapWorkerPolicy = `default-src 'none'; connect-src ${tiles}`;

export type PagePolicy = { imageOrigins?: readonly string[]; map?: boolean; appLink?: boolean };

export function securityHeaders(options: PagePolicy = {}) {
  const images = ["'self'", "data:", ...(options.map ? ["blob:"] : []), ...(options.imageOrigins ?? [])].join(" ");
  const scripts = options.map ? `; script-src 'self'; worker-src 'self'; connect-src 'self' ${tiles}` : options.appLink ? "; script-src 'self'; worker-src 'none'" : "";
  return {
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": `default-src 'none'; style-src '${pageStylesheet.hash}'${options.map ? " 'self'" : ""}; img-src ${images}${scripts}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  } as const;
}

// The landing page carries its own <meta> policy (Astro's security.csp hashes its inline styles); a <meta> policy can't set frame-ancestors, so the header does.
export const landingPolicy = "frame-ancestors 'none'";

// The pages inline this stylesheet; its hash is their whole style-src (a test keeps it in step with the text).
export const pageStylesheet = { hash: "sha256-InpUxQZZaylcVWB589FmqVwo8nZbks104BEvKWtkSEU=", text: `
:root { color-scheme: light dark; --bg: #fff; --fg: #111; --muted: #6b6b6b; --rule: #e6e6e6; --link: #111; }
@media (prefers-color-scheme: dark) { :root { --bg: #0b0b0b; --fg: #f2f2f2; --muted: #9a9a9a; --rule: #262626; --link: #fff; } }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 17px/1.6 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.page { max-width: 680px; margin: 0 auto; padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(32px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left)); }
header { padding: 20px 0 8px; }
.wordmark { font-weight: 650; font-stretch: 125%; letter-spacing: 0.01em; color: var(--fg); text-decoration: none; }
main { padding: 8px 0 24px; }
h1 { font-size: 34px; line-height: 1.15; margin: 24px 0 8px; letter-spacing: -0.01em; }
h2 { font-size: 20px; line-height: 1.3; margin: 36px 0 8px; }
p, li { color: var(--fg); }
em { color: var(--muted); }
ul { padding-left: 1.2em; }
li { margin: 6px 0; }
a { color: var(--link); text-decoration-thickness: 1px; text-underline-offset: 3px; }
code { font: 0.85em/1.5 ui-monospace, "SF Mono", Menlo, monospace; overflow-wrap: anywhere; }
pre { margin: 12px 0 16px; padding: 12px 16px; border-radius: 12px; background: var(--rule); white-space: pre-wrap; }
footer { border-top: 1px solid var(--rule); padding-top: 16px; color: var(--muted); font-size: 15px; }
footer a { color: var(--muted); }
.display { font-size: min(12vw, 84px); line-height: 0.9; font-weight: 800; font-stretch: 75%; text-transform: uppercase; letter-spacing: -0.01em; margin: 18vh 0 20px; }
.display span { display: block; white-space: nowrap; }
.lede { font-size: 20px; line-height: 1.45; margin: 0 0 8px; max-width: 30ch; }
.soon { color: var(--muted); margin: 0 0 48px; }
.meta { color: var(--muted); margin: 0 0 20px; }
.spot-page { max-width: 640px; display: flex; flex-direction: column; min-height: 100svh; overflow-wrap: anywhere; }
.spot-page header { display: flex; gap: 18px; justify-content: space-between; align-items: center; padding: 0; }
.spot-page .wordmark { font-size: 16px; font-weight: 700; letter-spacing: -0.025em; }
.spot-page header a { display: flex; align-items: center; min-height: 44px; text-decoration: none; }
.spot-page .more { color: var(--muted); font-size: 14px; font-weight: 500; gap: 5px; }
.spot-page .more svg { flex: none; width: 16px; height: 16px; }
.spot-page main { padding: 14px 0 0; }
.spot-page footer { margin-top: auto; border: 0; padding-top: 36px; font-size: 13px; }
.spot { padding: 32px 0; }
.spot:has(.spot-cover) { display: grid; align-items: center; grid-template-columns: 1.2fr 1fr; gap: 30px; padding: 0; }
.spot-cover { display: block; width: 100%; height: auto; border-radius: 12px; background: var(--rule); }
.spot h1 { margin: 0; font-size: 30px; line-height: 1.1; letter-spacing: -0.02em; text-wrap: balance; }
.spot .meta { margin: 8px 0 26px; font-size: 16px; line-height: 1.3; }
.spot .button { display: inline-flex; align-items: center; justify-content: center; min-height: 46px; margin: 0; font-size: 16px; line-height: 1.3; }
@media (max-width: 595px) {
  .spot-page header { display: contents; }
  .spot-page .wordmark { align-self: flex-start; font-size: 15px; }
  .spot-page main { padding-top: 10px; }
  .spot-page .more { order: 1; align-self: center; margin-top: 6px; }
  .spot-page footer { order: 2; }
  .spot { padding: 10px 0 0; }
  .spot:has(.spot-cover) { display: block; }
  .spot-cover { max-width: 390px; margin: 0 auto 18px; }
  .spot h1 { font-size: clamp(24px, 7.2vw, 30px); }
  .spot .meta { margin: 5px 0 20px; font-size: 15px; }
  .spot .button { width: 100%; }
}
@media (hover: hover) and (pointer: fine) {
  .spot-page .more:hover { text-decoration: underline; }
  .spot .button:hover { opacity: 0.88; }
}
.spot .button:active { opacity: 0.72; }
@media (prefers-reduced-motion: no-preference) {
  .spot .button { transition: transform 130ms cubic-bezier(.23,1,.32,1), opacity 120ms ease; }
  .spot .button:active { transform: scale(.97); }
}
.code { font: 600 28px/1.2 ui-monospace, "SF Mono", Menlo, monospace; letter-spacing: 0.08em; margin: 16px 0 24px; }
.spots { list-style: none; padding: 0; margin: 24px 0 8px; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 20px 14px; }
.spots li, .places li { margin: 0; }
.spots a, .places a { display: block; color: var(--fg); text-decoration: none; }
.spots img { display: block; width: 100%; height: auto; aspect-ratio: 1; object-fit: cover; border-radius: 14px; background: var(--rule); margin: 0 0 8px; }
.spots b { display: block; font-size: 16px; line-height: 1.3; }
.spots span, .places span { display: block; color: var(--muted); font-size: 14px; line-height: 1.4; }
.places { list-style: none; padding: 0; margin: 16px 0 8px; }
.places li { border-top: 1px solid var(--rule); }
.places a { padding: 12px 0; }
.places b { font-weight: 600; }
.cta { margin: 40px 0 0; padding: 8px 0 0; border-top: 1px solid var(--rule); }
.cta h2 { margin-top: 24px; }
body { overflow-x: clip; }
.back { margin: 8px 0 0; font-size: 15px; }
.back a { color: var(--muted); text-decoration: none; }
.map { display: block; width: min(1080px, 100vw); height: min(64vh, 560px); margin: 20px 0 8px calc(50% - min(540px, 50vw)); background: var(--rule); }
.map[hidden] { display: none; }
@media (min-width: 1100px) { .map { border-radius: 18px; overflow: hidden; } }
${pinStyles}
@media (prefers-color-scheme: dark) {
${darkPinStyles("  ")}
}
${pinCardStyles}
.button { display: inline-block; padding: 12px 22px; border-radius: 999px; background: var(--fg); color: var(--bg); font-weight: 600; text-decoration: none; margin: 0 0 16px; }
` };

export const appStoreLink = `<a id="open-in-app" class="button" href="${site.appStore}">Open in app</a>`;

export const escapeHTML = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function shareTags(options: { title: string; description: string; card: ShareImage; url?: string }) {
  const tags: [string, string, string][] = [
    ["property", "og:type", "website"],
    ["property", "og:site_name", site.name],
    ["property", "og:locale", "en_US"],
    ["property", "og:title", options.title],
    ["property", "og:description", options.description],
    ...(options.url === undefined ? [] : [["property", "og:url", options.url] as [string, string, string]]),
    ["property", "og:image", options.card.url],
    ["property", "og:image:type", "image/jpeg"],
    ["property", "og:image:width", String(options.card.width ?? shareImageSize.width)],
    ["property", "og:image:height", String(options.card.height ?? shareImageSize.height)],
    ["property", "og:image:alt", options.card.alt],
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:title", options.title],
    ["name", "twitter:description", options.description],
    ["name", "twitter:image", options.card.url],
    ["name", "twitter:image:alt", options.card.alt],
  ];
  return tags.map(([attribute, key, value]) => `<meta ${attribute}="${key}" content="${escapeHTML(value)}">`).join("\n");
}

export function layout(options: {
  title: string;
  description: string;
  body: string;
  card: ShareImage;
  url?: string;
  markdownTwin?: string;
  noindex?: boolean;
  jsonLd?: object;
  map?: boolean;
  spot?: { city: string | null; slug: string | null | undefined };
}) {
  const { spot } = options;
  const more = spot?.city && spot.slug
    ? `<a class="more" href="/cities/${escapeHTML(spot.slug)}">More spots in ${escapeHTML(spot.city)}<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10h12m-5-5 5 5-5 5"/></svg></a>`
    : "";
  const alternate = options.markdownTwin
    ? `<link rel="alternate" type="text/markdown" href="${options.markdownTwin}">`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
${options.map ? `<meta name="apple-itunes-app" content="app-id=${site.appStoreId}">` : ""}
<title>${escapeHTML(options.title)}</title>
<meta name="description" content="${escapeHTML(options.description)}">
${options.noindex ? '<meta name="robots" content="noindex">\n' : ""}${shareTags(options)}
${options.url === undefined ? "" : `<link rel="canonical" href="${escapeHTML(options.url)}">\n`}${alternate}${options.jsonLd === undefined ? "" : `<script type="application/ld+json">${JSON.stringify(options.jsonLd).replaceAll("<", "\\u003c")}</script>\n`}
${options.map ? '<link rel="stylesheet" href="/maps/maplibre-gl.css">\n<script type="module" src="/maps/city-map.js"></script>\n' : ""}<style>${pageStylesheet.text}</style>
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" type="image/png" href="/favicon.png" sizes="96x96">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
</head>
<body>
<div class="page${spot ? " spot-page" : ""}">
<header><a class="wordmark" href="/">${site.name}</a>${more}</header>
<main>
${options.body}
</main>
<footer><a href="/terms">Terms of Use</a> · <a href="/privacy">Privacy Policy</a></footer>
</div>
</body>
</html>
`;
}
