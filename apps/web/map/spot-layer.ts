import type { GeoJSONSource, LngLatLike, Map as MapLibreMap, Marker } from "maplibre-gl";
import type { PinFeature, PinProperties, Pins } from "./pins.ts";

type Library = Pick<typeof import("maplibre-gl"), "LngLatBounds" | "Marker" | "Popup">;

export type SpotLayerOptions = {
  readonly dark: () => boolean;
  readonly card: (spot: PinFeature) => HTMLElement;
  /** For a short map: each card opens below its pin, and the map moves the pin up to make room for it. */
  readonly roomForCards?: boolean;
};

const POPUP_OFFSET = 26;

export const openFreeMapStyle = (dark: boolean) => `https://tiles.openfreemap.org/styles/${dark ? "dark" : "positron"}`;

export function pinsBounds(maplibre: Library, pins: Pins) {
  const bounds = new maplibre.LngLatBounds();
  for (const feature of pins.features) bounds.extend(feature.geometry.coordinates);
  return bounds;
}

/** Draws `pins` on every style the map loads, so a theme change keeps them. */
export function showSpots(maplibre: Library, map: MapLibreMap, pins: Pins, options: SpotLayerOptions) {
  map.on("style.load", () => addLayers(map, pins, options.dark()));
  map.on("click", "clusters", async (event) => {
    const cluster = event.features?.[0];
    const clusterId: unknown = cluster?.properties.cluster_id;
    if (!cluster || typeof clusterId !== "number" || cluster.geometry.type !== "Point") return;
    const zoom = await map.getSource<GeoJSONSource>("spots")?.getClusterExpansionZoom(clusterId);
    map.easeTo({ center: cluster.geometry.coordinates as LngLatLike, zoom: zoom ?? map.getZoom() + 2 });
  });
  map.on("mouseenter", "clusters", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "clusters", () => (map.getCanvas().style.cursor = ""));
  const sync = syncMarkers(maplibre, map, pins, options);
  map.on("data", (event) => {
    if (event.dataType === "source" && "sourceId" in event && event.sourceId === "spots") sync();
  });
  map.on("moveend", sync);
}

function addLayers(map: MapLibreMap, pins: Pins, dark: boolean) {
  map.addSource("spots", { type: "geojson", data: pins, cluster: true, clusterRadius: 44, clusterMaxZoom: 13 });
  map.addLayer({
    id: "clusters",
    type: "circle",
    source: "spots",
    filter: ["has", "point_count"],
    paint: {
      "circle-color": dark ? "#f2f2f2" : "#111111",
      "circle-radius": ["step", ["get", "point_count"], 18, 10, 22, 50, 28],
      "circle-stroke-width": 3,
      "circle-stroke-color": dark ? "#0b0b0b" : "#ffffff",
    },
  });
  map.addLayer({
    id: "cluster-count",
    type: "symbol",
    source: "spots",
    filter: ["has", "point_count"],
    layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": ["Noto Sans Bold"], "text-size": 14 },
    paint: { "text-color": dark ? "#0b0b0b" : "#ffffff" },
  });
}

function syncMarkers(maplibre: Library, map: MapLibreMap, pins: Pins, options: SpotLayerOptions) {
  // MapLibre rounds coordinates to the tile grid. Keep the original point for directions.
  const spots = new globalThis.Map(pins.features.map((spot) => [spot.properties.id, spot]));
  const markers = new globalThis.Map<string, Marker>();
  return () => {
    const shown = new Set<string>();
    for (const feature of map.querySourceFeatures("spots")) {
      const id: unknown = feature.properties.id;
      if (typeof id !== "string") continue;
      const spot = spots.get(id);
      if (!spot) continue;
      const { properties } = spot;
      shown.add(id);
      if (markers.has(id)) continue;
      const popup = new maplibre.Popup({
        offset: POPUP_OFFSET,
        closeButton: false,
        focusAfterOpen: false,
        ...(options.roomForCards && { anchor: "top" as const, maxWidth: "none" }),
      }).setDOMContent(options.card(spot));
      if (options.roomForCards) {
        popup.on("open", () => {
          const height = popup.getElement().offsetHeight + POPUP_OFFSET;
          map.easeTo({ center: popup.getLngLat(), offset: [0, -height / 2] });
        });
      }
      const marker = new maplibre.Marker({ element: pin(properties) }).setLngLat(spot.geometry.coordinates).setPopup(popup).addTo(map);
      markers.set(id, marker);
    }
    for (const [id, marker] of markers) {
      if (shown.has(id)) continue;
      marker.remove();
      markers.delete(id);
    }
  };
}

function pin(properties: PinProperties) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pin";
  button.setAttribute("aria-label", properties.title);
  if (typeof properties.pin === "string") {
    const image = document.createElement("img");
    image.src = properties.pin;
    image.alt = "";
    image.width = 40;
    image.height = 40;
    button.append(image);
  } else if (Object.hasOwn(glyphs, properties.kind)) {
    // INVARIANT: pins.json is cached apart from this script, so an older answer may name no kind.
    button.dataset.kind = properties.kind;
    button.append(glyph(glyphs[properties.kind]));
  }
  return button;
}

type Glyph = { stroke?: string; fill?: string };
const glyphs: Record<PinProperties["kind"], Glyph> = {
  street: { stroke: "M7 3 5 21M17 3l2 18M12 4v3M12 10.5v3M12 17v3" },
  park: { stroke: "M3 10.5c1 1.6 2.2 2.2 3.6 2.2h10.8c1.4 0 2.6-.6 3.6-2.2", fill: "M5.4 16.5a1.9 1.9 0 1 0 3.8 0 1.9 1.9 0 1 0-3.8 0ZM14.8 16.5a1.9 1.9 0 1 0 3.8 0 1.9 1.9 0 1 0-3.8 0Z" },
  diy: { stroke: "M13 11 5 19", fill: "M9.5 7.5 14 3l7 7-2.2 2.2-2.6-1.4-2.5 2.5z" },
  plaza: { fill: "M12 3.5 21 8.5H3zM5 10.5h3v7H5zM10.5 10.5h3v7h-3zM16 10.5h3v7h-3zM3 19h18v2H3z" },
};

export function glyph({ stroke, fill }: Glyph) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  if (stroke) {
    const path = document.createElementNS(namespace, "path");
    path.setAttribute("d", stroke);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "2.4");
    path.setAttribute("stroke-linecap", "round");
    svg.append(path);
  }
  if (fill) {
    const path = document.createElementNS(namespace, "path");
    path.setAttribute("d", fill);
    path.setAttribute("fill", "currentColor");
    path.setAttribute("fill-rule", "evenodd");
    svg.append(path);
  }
  return svg;
}

export function cardContent(properties: PinProperties) {
  const content = document.createDocumentFragment();
  if (typeof properties.photo === "string") {
    const image = document.createElement("img");
    image.src = properties.photo;
    image.alt = "";
    content.append(image);
  }
  const title = document.createElement("b");
  title.textContent = properties.title;
  const meta = document.createElement("span");
  meta.textContent = properties.meta;
  content.append(title, meta);
  return content;
}
