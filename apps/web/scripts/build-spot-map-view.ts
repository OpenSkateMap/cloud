import { writeFile } from "node:fs/promises";
import { buildSpotMapView } from "../site/spot-map-view.ts";

// The API serves the view as its MCP App resource: it imports the module written here (gitignored, built before it runs).
const [output] = process.argv.slice(2);
if (!output) throw new Error("Usage: bun run scripts/build-spot-map-view.ts <module.ts>");
await writeFile(output, `export const spotMapViewHTML = ${JSON.stringify(await buildSpotMapView())};\n`);
