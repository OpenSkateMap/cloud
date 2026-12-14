import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { darkPinStyles, pinCardStyles, pinStyles } from "../map/pin-styles.ts";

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
${pinCardStyles}`;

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
