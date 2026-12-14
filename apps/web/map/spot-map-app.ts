// The agents' spot map: an MCP App view that draws search_spots' answer, inlined whole into one HTML resource.
import { App, applyDocumentTheme, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Popup, setWorkerUrl } from "maplibre-gl";
import { z } from "zod";
import { kindTitles, spotKinds } from "../site/spot-card-layout.ts";
import { site } from "../site/site.ts";
import { photoURL, pinURL, type Pins } from "./pins.ts";
import { openFreeMapStyle, pinsBounds, showSpots } from "./spot-layer.ts";

declare const MAPLIBRE_WORKER: string;

const SpotsSchema = z.object({
  spots: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      kind: z.enum(spotKinds),
      city: z.string().nullable(),
      latitude: z.number(),
      longitude: z.number(),
      coverUrl: z.string().nullable(),
    }),
  ),
});
type Spots = z.infer<typeof SpotsSchema>["spots"];

const photosPrefix = `${site.photos}/`;
/** The cover's R2 key, only for a photo on our own host: anything else would load from a host the view doesn't allow. */
const coverKey = (url: string | null) => (url?.startsWith(photosPrefix) ? url.slice(photosPrefix.length) : null);

function pinsOf(spots: Spots): Pins {
  return {
    type: "FeatureCollection",
    features: spots.map((spot) => {
      const key = coverKey(spot.coverUrl);
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [spot.longitude, spot.latitude] },
        properties: {
          id: spot.id,
          title: spot.title,
          meta: [kindTitles[spot.kind], spot.city].filter(Boolean).join(" · "),
          pin: key === null ? null : pinURL(key),
          photo: key === null ? null : photoURL(key),
          kind: spot.kind,
        },
      };
    }),
  };
}

const container = document.getElementById("map");
const empty = document.getElementById("empty");
if (!container || !empty) throw new Error("The view's markup is missing");

// MapLibre would look for its worker beside its own module, which an inlined page doesn't have.
setWorkerUrl(URL.createObjectURL(new Blob([MAPLIBRE_WORKER], { type: "text/javascript" })));

const app = new App({ name: "OpenSkateMap spot map", version: "1.0.0" });
const prefersDark = matchMedia("(prefers-color-scheme: dark)");
let isDark = prefersDark.matches;
let map: MapLibreMap | undefined;

function applyTheme(context: McpUiHostContext | undefined) {
  const dark = context?.theme === undefined ? prefersDark.matches : context.theme === "dark";
  applyDocumentTheme(dark ? "dark" : "light");
  if (dark === isDark) return;
  isDark = dark;
  map?.setStyle(openFreeMapStyle(dark), { diff: false });
}

function draw(spots: Spots, into: HTMLElement, emptyNote: HTMLElement) {
  if (spots.length === 0) {
    emptyNote.hidden = false;
    return;
  }
  const pins = pinsOf(spots);
  const library = { LngLatBounds, Marker, Popup };
  into.hidden = false;
  map = new MapLibreMap({
    container: into,
    style: openFreeMapStyle(isDark),
    bounds: pinsBounds(library, pins),
    fitBoundsOptions: { padding: 48, maxZoom: 15 },
    cooperativeGestures: true,
    attributionControl: { compact: true },
  });
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  // MapLibre opens the compact attribution until the first drag; in a short chat map it covers the pins.
  map.once("load", () => {
    const attribution = into.querySelector(".maplibregl-compact-show");
    attribution?.classList.remove("maplibregl-compact-show");
    attribution?.removeAttribute("open");
  });
  showSpots(library, map, pins, {
    dark: () => isDark,
    roomForCards: true,
    spotURL: (id) => `${site.origin}/spots/${encodeURIComponent(id)}`,
    open: (url) => {
      app.openLink({ url }).catch((error: unknown) => console.error("The host didn't open the spot", error));
    },
  });
}

app.onhostcontextchanged = () => applyTheme(app.getHostContext());
app.ontoolresult = (result) => {
  if (map) return;
  const parsed = SpotsSchema.safeParse(result.structuredContent);
  if (!parsed.success) {
    console.error("The tool's answer isn't a list of spots", parsed.error.issues);
    return;
  }
  draw(parsed.data.spots, container, empty);
};

applyTheme(undefined);
app
  .connect()
  .then(() => applyTheme(app.getHostContext()))
  .catch((error: unknown) => console.error("The view couldn't reach its host", error));
