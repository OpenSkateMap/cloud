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
#map { height: 400px; }
#map[hidden] { display: none; }
#empty { margin: 0; padding: 16px; font: 15px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #6b6b6b; }
#empty[hidden] { display: none; }
${pinStyles}
${darkPinStyles('[data-theme="dark"] ')}
.maplibregl-popup { --paper: #fff; --ink: #161513; --note: #656361; --tile: #efeeec; }
[data-theme="dark"] .maplibregl-popup { --paper: #222221; --ink: #faf9f7; --note: #bdbbb8; --tile: #393938; }
.maplibregl-popup-anchor-top .maplibregl-popup-tip { border-bottom-color: var(--paper); }
.maplibregl-popup-content { background: var(--paper); border-radius: 22px; padding: 12px; box-shadow: 0 3px 8px #0002, 0 12px 32px #0003; }
.spot-card { display: flex; flex-direction: column; width: min(288px, 100vw - 48px); max-height: 264px; color: var(--ink); font: 14px/18px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.spot-card img { width: 100%; height: 132px; min-height: 0; object-fit: cover; border-radius: 13px; margin-bottom: 10px; background: var(--tile); }
.spot-card b, .spot-card span { flex: none; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; margin-inline: 3px; }
.spot-card b { font-size: 21px; line-height: 24px; letter-spacing: -0.03em; }
.spot-card span { color: var(--note); margin-top: 3px; }
.actions { display: grid; grid-template-columns: 2fr 3fr; gap: 8px; margin-top: 12px; }
.actions button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; min-height: 62px; border: 0; border-radius: 13px; padding: 4px; background: var(--tile); color: var(--ink); cursor: pointer; font: 600 13px/15px system-ui, sans-serif; }
.actions button:first-child { position: relative; z-index: 1; background: var(--ink); color: var(--paper); }
/* The cover and title still open the spot, with Directions above the extended tap target. */
.actions button:last-child::after { content: ""; position: absolute; inset: 0; border-radius: 22px; }
.actions svg { width: 22px; height: 22px; }
.actions button:active { opacity: 0.7; }
@media (hover: hover) { .actions button:hover { box-shadow: inset 0 0 0 40px #80808026; } }`;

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
