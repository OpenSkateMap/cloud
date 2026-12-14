import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { darkPinStyles, pinStyles } from "../map/pin-styles.ts";

const maplibreFile = (file: string) => readFile(fileURLToPath(import.meta.resolve(`maplibre-gl/dist/${file}`)), "utf8");

/** Inline script text ends at the first `</script`, and `<!--` or `<script` switch the HTML parser's script states. */
function inlineScript(code: string) {
  if (/<\/?script|<!--/i.test(code)) throw new Error("The spot map's script can't be inlined as it is");
  return code;
}

const viewStyles = `html, body { margin: 0; background: transparent; }
#map { position: relative; isolation: isolate; height: 400px; }
#map[hidden] { display: none; }
#empty { margin: 0; padding: 16px; font: 15px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #6b6b6b; }
#empty[hidden] { display: none; }
${pinStyles}
${darkPinStyles('[data-theme="dark"] ')}
body { position: relative; --paper: #fff; --ink: #171715; --note: #656560; --tile: #eee; --glass: #ffffffde; --edge: #fffffff2; }
[data-theme="dark"] body { --paper: #191918; --ink: #fafaf9; --note: #bdbdb9; --tile: #404040; --glass: #282827ee; --edge: #ffffff26; }
.pin[aria-pressed="true"] { z-index: 1; outline: 3px solid var(--ink); outline-offset: 1px; }
.spot-card { position: absolute; right: 33px; bottom: 12px; box-sizing: border-box; width: min(358px, 100% - 20px); display: flex; align-items: center; gap: 10px; padding: 9px 13px 9px 9px; border: 1px solid var(--edge); border-radius: 24px; background: var(--paper); color: var(--ink); box-shadow: 0 1px 3px #0001, 0 6px 26px #0002, 0 0 0 1px #0001; }
.spot-card[inert] { opacity: 0; pointer-events: none; }
@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .spot-card { background: var(--glass); -webkit-backdrop-filter: blur(22px) saturate(140%); backdrop-filter: blur(22px) saturate(140%); }
}
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
  .spot-card { background: var(--paper); border-color: var(--note); }
}
.spot-card button { display: flex; align-items: center; min-height: 44px; border: 0; background: none; padding: 0; color: inherit; cursor: pointer; font: 14px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.spot-card .subject { min-width: 0; flex: 1; gap: 10px; text-align: start; border-radius: 16px; }
.tile { position: relative; display: grid; place-items: center; flex: none; width: 64px; height: 64px; background: var(--tile); border-radius: 16px; color: var(--note); }
.tile svg { width: 26px; height: 26px; }
.tile img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 50% 69%; border-radius: inherit; }
.label { min-width: 0; overflow-wrap: anywhere; }
.name { display: flex; align-items: center; gap: 4px; }
.label b, .label > span:last-child { display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; -webkit-line-clamp: 3; }
.label b { font-size: 16px; line-height: 1.15; letter-spacing: -0.02em; font-weight: 650; }
.label > span:last-child { color: var(--note); margin-top: 4px; }
.name svg { flex: none; width: 11px; height: 16px; color: var(--note); }
.spot-card .directions { flex: none; gap: 6px; justify-content: center; font-weight: 600; letter-spacing: -0.01em; border-radius: 999px; color: var(--paper); background: var(--ink); padding: 0 13px; }
.directions svg { width: 19px; height: 19px; }
@media (max-width: 595px) {
  .spot-card { right: 0; left: 0; margin: auto; }
}
@media (max-width: 370px) {
  .spot-card { gap: 7px; padding: 8px 10px 8px 8px; border-radius: 21px; }
  .spot-card button { font-size: 13px; }
  .spot-card .subject { gap: 8px; }
  .tile { width: 54px; height: 58px; border-radius: 13px; }
  .spot-card .directions { padding-inline: 11px; }
  .directions svg { width: 16px; }
}
@media (max-width: 330px) {
  .directions svg { display: none; }
  .label b { font-size: 15px; }
  .tile { width: 50px; height: 56px; }
}
@media (max-width: 285px) {
  .spot-card { display: grid; grid-template-columns: 100%; }
  .tile { width: 44px; height: 44px; }
}
@media (hover: hover) and (pointer: fine) {
  .subject:hover b { text-decoration: underline; text-underline-offset: 3px; }
  .directions:hover { opacity: .88; }
}
.spot-card button:active { opacity: .72; }
@media (prefers-reduced-motion: no-preference) {
  .spot-card { transition: opacity 140ms ease-out; }
  .spot-card button { transition: transform 130ms cubic-bezier(.23,1,.32,1), opacity 120ms ease; }
  .spot-card button:active { transform: scale(.97); }
}`;

/**
 * The agents' spot map as one self-contained HTML document: MapLibre, its worker and stylesheet, and the view's script
 * all inline, since an MCP App resource is a single document with no origin of its own to load them from.
 */
export async function buildSpotMapView() {
  const built = await Bun.build({
    entrypoints: [path.join(import.meta.dirname, "../map/spot-map-app.ts")],
    target: "browser",
    format: "esm",
    minify: true,
    define: { MAPLIBRE_WORKER: JSON.stringify(await maplibreFile("maplibre-gl-worker.mjs")) },
  });
  const [script] = built.outputs;
  if (!built.success || !script || built.outputs.length !== 1) throw new AggregateError(built.logs, "The spot map's script didn't build");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenSkateMap spots</title>
<style>${await maplibreFile("maplibre-gl.css")}</style>
<style>${viewStyles}</style>
</head>
<body>
<div id="map" hidden></div>
<p id="empty" hidden>No spots matched.</p>
<script type="module">${inlineScript(await script.text())}</script>
</body>
</html>
`;
}
