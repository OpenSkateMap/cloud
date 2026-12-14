// The agents' spot map: an MCP App view that draws search_spots' answer, inlined whole into one HTML resource.
import { App, applyDocumentTheme, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Popup, setWorkerUrl } from "maplibre-gl";
import { z } from "zod";
import { kindTitles, spotKinds } from "../site/spot-card-layout.ts";
import { site } from "../site/site.ts";
import { photoURL, pinURL, type PinFeature, type Pins } from "./pins.ts";
import { cardContent, glyph, openFreeMapStyle, pinsBounds, showSpots } from "./spot-layer.ts";

declare const MAPLIBRE_WORKER: string;

const warnings = new Map([
  ["busty", "Busty"],
  ["knobbed", "Knobbed"],
  ["demolished", "Demolished"],
]);

const SpotsSchema = z.object({
  spots: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      kind: z.enum(spotKinds),
      city: z.string().nullable(),
      condition: z.string().optional(),
      distanceM: z.number().nonnegative().optional(),
      latitude: z.number(),
      longitude: z.number(),
      coverUrl: z.string().nullable(),
    }),
  ),
});
type Spots = z.infer<typeof SpotsSchema>["spots"];

function details(spot: Spots[number]) {
  const meters = spot.distanceM;
  const distance = meters === undefined ? null : meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(1)} km`;
  return [kindTitles[spot.kind], spot.city, spot.condition && warnings.get(spot.condition), distance].filter(Boolean).join(" · ");
}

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
          meta: details(spot),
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
    card: spotCard,
  });
}

function action(label: string, icon: SVGElement, url: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.append(icon, label);
  button.addEventListener("click", async () => {
    try {
      const { isError } = await app.openLink({ url });
      if (isError) console.error("The host declined to open the link");
    } catch (error) {
      console.error("The host couldn't open the link", error);
    }
  });
  return button;
}

function spotCard({ properties, geometry }: PinFeature) {
  const [longitude, latitude] = geometry.coordinates;
  const turn = glyph({ fill: "M10.6 1.6a2 2 0 0 1 2.8 0l9 9a2 2 0 0 1 0 2.8l-9 9a2 2 0 0 1-2.8 0l-9-9a2 2 0 0 1 0-2.8zM8 16h2v-4h4v3l4-4-4-4v3h-4a2 2 0 0 0-2 2z" });
  const directions = action("Directions", turn, `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`);
  directions.setAttribute("aria-label", "Directions in Google Maps");
  const pin = glyph({ fill: "M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13Zm0-10a3 3 0 1 0 0-6 3 3 0 1 0 0 6Z" });
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.append(directions, action("View spot", pin, `${site.origin}/spots/${encodeURIComponent(properties.id)}`));
  const card = document.createElement("div");
  card.className = "spot-card";
  card.append(cardContent(properties), actions);
  return card;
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
