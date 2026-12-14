import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { spotMapViewHTML } from "./spot-map-view.gen.ts";

/** search_spots' answer drawn on a map (MCP Apps); hosts without MCP Apps read the tool's text as before. */
export const SPOT_MAP_URI = "ui://openskatemap/spot-map.html";

// Only what the view loads: OpenFreeMap's style, tiles, glyphs and sprites (fetched), and the spots' covers (<img>).
// No `domain`: each host has its own format for it, and the view needs no stable origin.
export const spotMapMeta = {
  ui: {
    csp: { connectDomains: ["https://tiles.openfreemap.org"], resourceDomains: ["https://images.openskatemap.app"] },
    prefersBorder: true,
  },
};

export function registerSpotMap(server: McpServer) {
  registerAppResource(
    server,
    "Spot map",
    SPOT_MAP_URI,
    { description: "The spots search_spots found, on a map", _meta: spotMapMeta },
    async () => ({ contents: [{ uri: SPOT_MAP_URI, mimeType: RESOURCE_MIME_TYPE, text: spotMapViewHTML, _meta: spotMapMeta }] }),
  );
}
