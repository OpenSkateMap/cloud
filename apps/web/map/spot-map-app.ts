// The agents' spot map: an MCP App view that draws search_spots' answer, inlined whole into one HTML resource.
import { App, applyDocumentTheme, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { AttributionControl, LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, setWorkerUrl } from "maplibre-gl";
import { z } from "zod";
import { kindTitles, spotKinds } from "../site/spot-card-layout.ts";
import { site } from "../site/site.ts";
import { panForSelection } from "./selection.ts";
import { glyphs, photoURL, pinURL, type PinFeature, type Pins } from "./pins.ts";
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
  const library = { LngLatBounds, Marker };
  into.hidden = false;
  map = new MapLibreMap({
    container: into,
    style: openFreeMapStyle(isDark),
    bounds: pinsBounds(library, pins),
    fitBoundsOptions: { padding: 48, maxZoom: 15 },
    cooperativeGestures: true,
    attributionControl: false,
  });
  map.addControl(new AttributionControl({ compact: true }), "top-left");
  map.addControl(new NavigationControl({ showCompass: false }), "top-right");
  // MapLibre opens the compact attribution until the first drag; in a short chat map it covers the pins.
  map.once("load", () => {
    const attribution = into.querySelector(".maplibregl-compact-show");
    attribution?.classList.remove("maplibregl-compact-show");
    attribution?.removeAttribute("open");
  });
  showSpots(library, map, pins, { dark: () => isDark, ...selection(map) });
}

function selection(map: MapLibreMap) {
  const card = document.createElement("div");
  card.className = "spot-card";
  card.inert = true;
  map.getContainer().after(card);
  let selected: HTMLElement | undefined;

  function dismiss() {
    selected?.setAttribute("aria-pressed", "false");
    selected = undefined;
    card.inert = true;
  }

  function reveal() {
    if (!selected) return;
    const pin = selected.getBoundingClientRect();
    const panel = card.getBoundingClientRect();
    const bounds = map.getContainer().getBoundingClientRect();
    const [dx, dy] = panForSelection(pin, panel, bounds);
    if (dx || dy) map.panBy([dx, dy], { duration: 240 });
  }

  map.on("click", dismiss);
  map.on("resize", reveal);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !selected) return;
    selected.focus({ preventScroll: true });
    dismiss();
  });

  return {
    onMarker(marker: Marker, spot: PinFeature) {
      const pin = marker.getElement();
      pin.setAttribute("aria-pressed", "false");
      pin.addEventListener("click", (event) => {
        event.stopPropagation();
        if (selected === pin) {
          dismiss();
          return;
        }
        selected?.setAttribute("aria-pressed", "false");
        selected = pin;
        pin.setAttribute("aria-pressed", "true");
        card.replaceChildren(...spotActions(spot));
        card.inert = false;
        reveal();
        if (event.detail === 0) card.querySelector("button")?.focus({ preventScroll: true });
      });
    },
    onRemove(marker: Marker) {
      if (selected === marker.getElement()) dismiss();
    },
  };
}

function action(name: string, url: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = name;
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

function spotActions({ properties, geometry }: PinFeature) {
  const [longitude, latitude] = geometry.coordinates;
  const turn = glyph({ fill: "M10.6 1.6a2 2 0 0 1 2.8 0l9 9a2 2 0 0 1 0 2.8l-9 9a2 2 0 0 1-2.8 0l-9-9a2 2 0 0 1 0-2.8zM8 16h2v-4h4v3l4-4-4-4v3h-4a2 2 0 0 0-2 2z" });
  const directions = action("directions", `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`);
  directions.append(turn, "Directions");
  directions.setAttribute("aria-label", "Directions in Google Maps");

  const subject = action("subject", `${site.origin}/spots/${encodeURIComponent(properties.id)}`);
  const tile = document.createElement("span");
  tile.className = "tile";
  tile.append(glyph(glyphs[properties.kind]));
  const { image, title, meta } = cardContent(properties);
  if (image) tile.append(image);
  const label = document.createElement("span");
  label.className = "label";
  const name = document.createElement("span");
  name.className = "name";
  name.append(title, glyph({ stroke: "M8 4l8 8-8 8" }));
  label.append(name, meta);
  subject.append(tile, label);
  return [subject, directions];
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
