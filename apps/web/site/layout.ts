import { darkPinStyles, pinStyles } from "../map/pin-styles.ts";
import { iconFile } from "./home.ts";
import { site } from "./site.ts";

export type ShareImage = { url: string; alt: string; width?: number; height?: number };

export const shareImageSize = { width: 1200, height: 630 } as const;

const tiles = "https://tiles.openfreemap.org";

/** The map's worker is a module of its own, so it carries its own policy: it only fetches tiles and glyphs. */
export const mapWorkerPolicy = `default-src 'none'; connect-src ${tiles}`;

export type PagePolicy = { imageOrigins?: readonly string[]; map?: boolean; appLink?: boolean };

/** The pages with the map behind them: their script, the tiles and the spots' photos. */
export const mapPolicy = { map: true, imageOrigins: [site.photos] } as const satisfies PagePolicy;
export const homePolicy = mapPolicy;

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

// The pages inline this stylesheet; its hash is their whole style-src (a test keeps it in step with the text).
export const pageStylesheet = { hash: "sha256-g9M5LCs4Pfii4IHrxfbdx+x03aL4dOAJVz+6W6FXq8c=", text: `
:root { color-scheme: light dark; --bg: #fff; --fg: #000; --muted: #6e6e73; --fill: rgba(118, 118, 128, 0.12); --press: rgba(118, 118, 128, 0.2); --rule: rgba(60, 60, 67, 0.14); --grab: rgba(60, 60, 67, 0.3); --land: #f2efe9; --glass: rgba(255, 255, 255, 0.82); --edge: rgba(255, 255, 255, 0.7); --out: cubic-bezier(0.23, 1, 0.32, 1); }
@media (prefers-color-scheme: dark) { :root { --bg: #1c1c1e; --fg: #fff; --muted: #98989f; --fill: rgba(118, 118, 128, 0.24); --press: rgba(118, 118, 128, 0.36); --rule: rgba(84, 84, 88, 0.6); --grab: rgba(235, 235, 245, 0.3); --land: #0c0c0c; --glass: rgba(30, 30, 32, 0.8); --edge: rgba(255, 255, 255, 0.1); } }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; -webkit-tap-highlight-color: transparent; background: var(--bg); }
body { margin: 0; color: var(--fg); font: 1.0625rem/1.47 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased; overflow-wrap: anywhere; }
a { color: inherit; text-decoration-thickness: 1px; text-underline-offset: 3px; touch-action: manipulation; }
:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; border-radius: 8px; }
img { max-width: 100%; }
.sheet { max-width: 680px; margin: 0 auto; padding: env(safe-area-inset-top) max(20px, env(safe-area-inset-right)) max(36px, env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left)); }
.bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 60px; }
.brand { display: inline-flex; align-items: center; gap: 9px; min-height: 44px; font-size: 1.0625rem; font-weight: 650; letter-spacing: -0.02em; text-decoration: none; }
.brand img { display: block; width: 28px; height: 28px; border-radius: 23%; }
.get, .more { display: inline-flex; align-items: center; gap: 5px; min-height: 44px; font-size: 0.9375rem; font-weight: 600; text-decoration: none; }
.get span { padding: 6px 14px; border-radius: 999px; background: var(--fill); }
.more { color: var(--muted); font-weight: 500; text-align: right; }
.more svg { flex: none; width: 16px; height: 16px; }
main { padding: 4px 0 28px; }
h1 { margin: 20px 0 6px; font-size: 1.75rem; line-height: 1.12; font-weight: 700; letter-spacing: -0.022em; text-wrap: balance; }
h2 { margin: 34px 0 8px; font-size: 1.25rem; line-height: 1.25; letter-spacing: -0.015em; }
p { margin: 0 0 14px; text-wrap: pretty; }
em { color: var(--muted); }
ul { padding-left: 1.2em; }
li { margin: 6px 0; }
code { font: 0.85em/1.5 ui-monospace, "SF Mono", Menlo, monospace; }
pre { margin: 12px 0 16px; padding: 12px 16px; border-radius: 14px; background: var(--fill); white-space: pre-wrap; }
.lede { margin: 0 0 8px; font-size: 1.0625rem; line-height: 1.42; }
.meta, .soon, .fine { color: var(--muted); }
.meta { margin: 0 0 4px; font-size: 0.9375rem; line-height: 1.35; }
.fine { margin: 10px 0 0; font-size: 0.8125rem; text-align: center; }
.code { margin: 16px 0 24px; font: 600 1.75rem/1.2 ui-monospace, "SF Mono", Menlo, monospace; letter-spacing: 0.08em; }
.back { margin: 0; }
.back a { display: inline-flex; align-items: center; gap: 2px; min-height: 44px; margin-left: -4px; color: var(--muted); font-size: 0.9375rem; font-weight: 500; text-decoration: none; }
.back svg { width: 18px; height: 18px; }
.back + h1 { margin-top: 4px; }
.button { display: inline-flex; align-items: center; justify-content: center; min-height: 50px; padding: 0 22px; border-radius: 16px; background: var(--fg); color: var(--bg); font-weight: 600; letter-spacing: -0.01em; text-align: center; text-decoration: none; }
.button.quiet { background: var(--fill); color: var(--fg); }
.actions { display: flex; gap: 8px; margin: 18px 0 0; }
.actions .button { flex: 1; padding: 0 12px; }
.actions .button:first-child { flex: 2; }
.label { margin: 30px 0 0; padding: 0 0 8px; border-bottom: 1px solid var(--rule); color: var(--muted); font-size: 0.9375rem; font-weight: 600; letter-spacing: 0; }
.places, .spots, .facts { list-style: none; margin: 0; padding: 0; }
.places li, .spots li { margin: 0; }
.places a { display: grid; grid-template-columns: 1fr auto; align-items: center; column-gap: 12px; min-height: 58px; margin: 0 -10px; padding: 9px 10px; border-radius: 14px; text-decoration: none; }
.places li + li { box-shadow: 0 -1px 0 var(--rule); }
.places b { grid-column: 1; font-weight: 500; line-height: 1.25; }
.places span { grid-column: 1; color: var(--muted); font-size: 0.875rem; line-height: 1.3; }
.places a::after { content: ""; grid-area: 1 / 2 / span 2; width: 8px; height: 8px; margin-right: 3px; border: solid var(--grab); border-width: 2px 2px 0 0; rotate: 45deg; }
.all { display: inline-flex; align-items: center; min-height: 44px; color: var(--muted); font-size: 0.9375rem; font-weight: 500; text-decoration: none; }
.spots { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 18px 12px; margin: 16px 0 0; }
.spots a { display: block; text-decoration: none; }
.spots img { display: block; width: 100%; height: auto; aspect-ratio: 1; object-fit: cover; margin: 0 0 8px; border-radius: 18px; background: var(--fill); }
.spots b { display: block; font-size: 0.9375rem; font-weight: 600; line-height: 1.25; letter-spacing: -0.01em; }
.spots span { display: block; margin-top: 2px; color: var(--muted); font-size: 0.8125rem; line-height: 1.3; }
.shots { display: flex; gap: 10px; margin: 14px -20px 0; padding: 0 20px 6px; overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding: 0 20px; scrollbar-width: none; }
.shots img { flex: none; width: 138px; height: 300px; border-radius: 22px; box-shadow: 0 0 0 1px var(--rule); scroll-snap-align: start; background: var(--fill); }
.facts li { margin: 0; padding: 12px 0; font-size: 0.9375rem; line-height: 1.42; color: var(--muted); }
.facts li + li { border-top: 1px solid var(--rule); }
.facts b { display: block; margin-bottom: 1px; color: var(--fg); font-size: 1.0625rem; font-weight: 600; letter-spacing: -0.01em; }
.faq details + details { border-top: 1px solid var(--rule); }
.faq summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; padding: 10px 0; font-weight: 500; line-height: 1.3; cursor: pointer; list-style: none; }
.faq summary::-webkit-details-marker { display: none; }
.faq summary::after { content: ""; flex: none; width: 8px; height: 8px; margin: -4px 4px 0 0; border: solid var(--grab); border-width: 0 2px 2px 0; rotate: 45deg; }
.faq details[open] summary::after { margin-top: 4px; rotate: 225deg; }
.faq p { margin: 0 0 14px; color: var(--muted); font-size: 0.9375rem; line-height: 1.42; }
.cta { margin: 30px 0 0; padding: 18px; border-radius: 20px; background: var(--fill); }
.cta h2 { margin: 0 0 4px; font-size: 1.0625rem; }
.cta p { color: var(--muted); font-size: 0.9375rem; line-height: 1.4; }
.cta p:last-child { margin: 0; }
.cta .button { width: 100%; }
footer { padding-top: 16px; border-top: 1px solid var(--rule); color: var(--muted); font-size: 0.8125rem; line-height: 1.5; }
footer nav { display: flex; flex-wrap: wrap; gap: 2px 16px; }
footer nav a { display: inline-flex; align-items: center; min-height: 32px; text-decoration: none; }
footer p { margin: 10px 0 0; }
.spot-page { display: flex; flex-direction: column; max-width: 640px; min-height: 100svh; }
.spot-page footer { margin-top: auto; }
.spot { padding: 28px 0; }
.spot:has(.spot-cover) { display: grid; align-items: center; grid-template-columns: 1.2fr 1fr; gap: 28px; padding: 12px 0 28px; }
.spot-cover { display: block; width: 100%; height: auto; border-radius: 24px; background: var(--fill); }
.spot h1 { margin: 0; }
.spot .meta { margin: 6px 0 22px; font-size: 1.0625rem; }
@media (max-width: 595px) {
  .spot:has(.spot-cover) { display: block; }
  .spot-cover { margin: 0 0 18px; }
  .spot .button { width: 100%; }
}
.app { background: var(--land); }
.map { position: fixed; inset: 0; background: var(--land); }
.app .sheet { position: relative; z-index: 1; max-width: none; min-height: 46svh; margin: 54svh 0 0; padding-top: 0; border-radius: 26px 26px 0 0; background: var(--bg); box-shadow: 0 0 0 1px var(--rule), 0 -10px 40px rgba(0, 0, 0, 0.12); }
.app .sheet::before { content: ""; position: absolute; z-index: 3; top: 6px; left: 50%; width: 36px; height: 5px; margin-left: -18px; border-radius: 3px; background: var(--grab); }
.app .bar { position: sticky; top: 0; z-index: 2; margin: 0 -20px; padding: 12px 20px 0; border-radius: 26px 26px 0 0; background: var(--bg); }
.app h1 { margin-top: 10px; }
.hero h1 { margin: 12px 0 8px; font-size: 2.125rem; line-height: 1.06; letter-spacing: -0.028em; }
.place { position: relative; padding: 6px 0 4px; }
.place img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 22px; background: var(--fill); }
.place h2 { margin: 16px 44px 2px 0; font-size: 1.5rem; line-height: 1.15; letter-spacing: -0.02em; }
.place img + h2 { margin-right: 0; }
.place .meta { margin-bottom: 18px; font-size: 1.0625rem; }
.place .button { width: 100%; }
.place .close { position: absolute; top: 6px; right: 0; display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; background: var(--fill); color: var(--muted); cursor: pointer; }
.place img ~ .close { top: 16px; right: 10px; background: var(--glass); color: var(--fg); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }
.place .close::before { content: ""; position: absolute; inset: -6px; }
.place .close svg { width: 14px; height: 14px; }
#panel[data-place] > :not(.place) { display: none; }
.map .pin { border-radius: 32%; }
.map .pin[aria-pressed="true"] { z-index: 2; width: 58px; height: 58px; box-shadow: 0 8px 22px rgba(0, 0, 0, 0.36); }
.place h2:focus { outline: none; }
.map .maplibregl-ctrl-group, .map .maplibregl-ctrl-attrib { background: var(--glass); -webkit-backdrop-filter: blur(20px) saturate(180%); backdrop-filter: blur(20px) saturate(180%); }
.map .maplibregl-ctrl-group:not(:empty) { overflow: hidden; border-radius: 13px; box-shadow: 0 0 0 1px var(--rule), 0 4px 16px rgba(0, 0, 0, 0.12); }
.map .maplibregl-ctrl-group button { width: 40px; height: 40px; }
.map .maplibregl-ctrl-group button + button { border-top-color: var(--rule); }
.map .maplibregl-ctrl-top-right .maplibregl-ctrl { margin: 14px 14px 0 0; }
.map .maplibregl-ctrl-attrib, .map .maplibregl-ctrl-attrib a { color: var(--muted); }
@media (min-width: 760px) {
  .app .sheet { position: fixed; inset: 12px auto 12px 12px; width: 400px; min-height: 0; margin: 0; padding-bottom: 20px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; border: 1px solid var(--edge); border-radius: 26px; background: var(--bg); box-shadow: 0 0 0 1px var(--rule), 0 16px 48px rgba(0, 0, 0, 0.16); }
  .app .sheet::before { display: none; }
  .app .bar { position: static; padding-top: 6px; background: none; }
  @supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
    .app .sheet { background: var(--glass); -webkit-backdrop-filter: blur(30px) saturate(180%); backdrop-filter: blur(30px) saturate(180%); }
  }
}
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
  .app .sheet, .map .maplibregl-ctrl-group, .map .maplibregl-ctrl-attrib, .place img ~ .close { background: var(--bg); -webkit-backdrop-filter: none; backdrop-filter: none; }
  .app .sheet { border-color: var(--muted); }
}
@media (prefers-color-scheme: dark) {
  .map .maplibregl-ctrl-icon { filter: invert(1); }
}
@media (hover: hover) and (pointer: fine) {
  .places a:hover, .place .close:hover { background: var(--fill); }
  .button:hover { opacity: 0.88; }
  .get:hover span { background: var(--press); }
  .more:hover, .all:hover, .back a:hover, footer a:hover { color: var(--fg); }
  .spots a:hover b { text-decoration: underline; text-underline-offset: 3px; }
}
.places a:active, .get:active span { background: var(--press); }
.button:active { opacity: 0.8; }
@media (prefers-reduced-motion: no-preference) {
  .button, .get span, .place .close, .spots img { transition: transform 140ms var(--out), opacity 120ms ease, background-color 120ms ease; }
  .button:active, .get:active span, .place .close:active { transform: scale(0.97); }
  .spots a:active img { transform: scale(0.98); }
  .faq summary::after { transition: rotate 200ms var(--out), margin 200ms var(--out); }
  .map .pin { transition: width 180ms var(--out), height 180ms var(--out), box-shadow 180ms ease; }
  .place { transition: opacity 220ms var(--out), translate 220ms var(--out); }
  @starting-style { .place { opacity: 0; translate: 0 10px; } }
}
@media (prefers-reduced-motion: reduce) {
  .place { transition: opacity 200ms ease; }
  @starting-style { .place { opacity: 0; } }
}
${pinStyles}
@media (prefers-color-scheme: dark) {
${darkPinStyles("  ")}
}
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

const chevron = (path: string) => `<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;

export const backLink = (path: string, text: string) => `<p class="back"><a href="${path}">${chevron("M12 4.5 6.5 10l5.5 5.5")}${text}</a></p>`;

const footerLinks = [
  ["/cities", "Cities"],
  ["/agents", "AI Agents"],
  ["/support", "Support"],
  [site.github, "GitHub"],
  ["/terms", "Terms of Use"],
  ["/privacy", "Privacy Policy"],
] as const;

export function layout(options: {
  title: string;
  description: string;
  body: string;
  card: ShareImage;
  url?: string;
  markdownTwin?: string;
  noindex?: boolean;
  jsonLd?: object;
  /** The map behind the page, drawing the pins at this path. */
  map?: string;
  analytics?: boolean;
  footnote?: string;
  spot?: { city: string | null; slug: string | null | undefined };
}) {
  const { spot } = options;
  const aside = spot
    ? spot.city && spot.slug
      ? `<a class="more" href="/cities/${escapeHTML(spot.slug)}">More spots in ${escapeHTML(spot.city)}${chevron("M4 10h12m-5-5 5 5-5 5")}</a>`
      : ""
    : `<a class="get" href="${site.appStore}"><span>Get the App</span></a>`;
  const alternate = options.markdownTwin
    ? `<link rel="alternate" type="text/markdown" href="${options.markdownTwin}">`
    : "";
  const scripts = [options.map ? '<link rel="stylesheet" href="/maps/maplibre-gl.css">\n<script type="module" src="/maps/city-map.js"></script>' : "", options.analytics ? '<script type="module" src="/maps/analytics.js"></script>' : ""].filter(Boolean).join("\n");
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
${scripts ? `${scripts}\n` : ""}<style>${pageStylesheet.text}</style>
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" type="image/png" href="/favicon.png" sizes="96x96">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="sitemap" href="/sitemap-index.xml">
</head>
<body${options.map ? ' class="app"' : ""}>
${options.map ? `<div class="map" id="map" data-pins="${escapeHTML(options.map)}"></div>\n` : ""}<div class="sheet${spot ? " spot-page" : ""}">
<header class="bar"><a class="brand" href="/"><img src="/${iconFile}" width="28" height="28" alt="">${site.name}</a>${aside}</header>
<main id="panel">
${options.body}
</main>
<footer><nav aria-label="Footer">${footerLinks.map(([path, text]) => `<a href="${path}">${text}</a>`).join("")}</nav>${options.footnote ? `<p>${options.footnote}</p>` : ""}</footer>
</div>
</body>
</html>
`;
}
