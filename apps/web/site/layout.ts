import { site } from "./site.ts";

export type ShareImage = { url: string; alt: string; width?: number; height?: number };

export const shareImageSize = { width: 1200, height: 630 } as const;

const tiles = "https://tiles.openfreemap.org";

/** The map's worker is a module of its own, so it carries its own policy: it only fetches tiles and glyphs. */
export const mapWorkerPolicy = `default-src 'none'; connect-src ${tiles}`;

/**
 * Pages that show spot photos also allow images from the photo host. Map pages also allow, and only they:
 * MapLibre's stylesheet ('self' in style-src), our map module and MapLibre's ('self' in script-src), its tile worker
 * ('self' in worker-src), the pins and OpenFreeMap's style, tiles, glyphs and sprites (connect-src), and the images
 * MapLibre decodes from blobs (blob: in img-src). Never unsafe-inline or unsafe-eval.
 */
export function securityHeaders(options: { imageOrigins?: readonly string[]; map?: boolean } = {}) {
  const images = ["'self'", "data:", ...(options.map ? ["blob:"] : []), ...(options.imageOrigins ?? [])].join(" ");
  const map = options.map ? `; script-src 'self'; worker-src 'self'; connect-src 'self' ${tiles}` : "";
  return {
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": `default-src 'none'; style-src '${pageStylesheet.hash}'${options.map ? " 'self'" : ""}; img-src ${images}${map}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  } as const;
}

// The landing page carries its own <meta> policy (Astro's security.csp hashes its inline styles); a <meta> policy can't set frame-ancestors, so the header does.
export const landingPolicy = "frame-ancestors 'none'";

// The pages inline this stylesheet; its hash is their whole style-src (a test keeps it in step with the text).
export const pageStylesheet = { hash: "sha256-0I0fe1R4XiDe1Z3ICkP8go36h/sas0m7OxYLKjS9Y50=", text: `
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
.card { display: block; width: 100%; height: auto; border-radius: 16px; margin: 0 0 24px; }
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
.pin { display: block; width: 44px; height: 44px; padding: 0; border: 3px solid #fff; border-radius: 50%; background: #ddd; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28); cursor: pointer; overflow: hidden; }
.pin img { display: block; width: 100%; height: 100%; object-fit: cover; }
.pin svg { display: block; width: 20px; height: 20px; margin: auto; }
.pin[data-kind] { display: flex; align-items: center; justify-content: center; }
.pin[data-kind="street"] { background: #f5520a; color: #16130f; }
.pin[data-kind="plaza"] { background: #e7e1d6; color: #16130f; }
.pin[data-kind="park"] { background: #6b797d; color: #f1ede5; }
.pin[data-kind="diy"] { background: #23201c; color: #f5520a; }
@media (prefers-color-scheme: dark) {
  .pin[data-kind="street"] { background: #d94a0b; color: #120f0c; }
  .pin[data-kind="plaza"] { background: #3a3631; color: #e7e1d6; }
  .pin[data-kind="park"] { background: #3e494b; color: #e7e1d6; }
  .pin[data-kind="diy"] { background: #171513; color: #f5520a; }
}
.pin-card { display: block; width: 200px; color: #111; text-decoration: none; font: 15px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.pin-card img { display: block; width: 100%; height: 120px; object-fit: cover; border-radius: 8px; margin: 0 0 8px; }
.pin-card b { display: block; }
.pin-card span { display: block; color: #6b6b6b; font-size: 13px; }
.maplibregl-popup-content { border-radius: 14px; padding: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2); }
.button { display: inline-block; padding: 12px 22px; border-radius: 999px; background: var(--fg); color: var(--bg); font-weight: 600; text-decoration: none; margin: 0 0 16px; }
` };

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
}) {
  const alternate = options.markdownTwin
    ? `<link rel="alternate" type="text/markdown" href="${options.markdownTwin}">`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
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
<div class="page">
<header><a class="wordmark" href="/">${site.name}</a></header>
<main>
${options.body}
</main>
<footer><a href="/terms">Terms of Use</a> · <a href="/privacy">Privacy Policy</a></footer>
</div>
</body>
</html>
`;
}

