import type { GeoJSONSource, LngLatLike, Map as MapLibreMap, Marker } from "maplibre-gl";
import { glyphs, type Glyph, type PinFeature, type PinProperties, type Pins } from "./pins.ts";

type Library = Pick<typeof import("maplibre-gl"), "LngLatBounds" | "Marker">;

export type SpotLayerOptions = {
  readonly dark: () => boolean;
  readonly onMarker: (marker: Marker, spot: PinFeature) => void;
  readonly onRemove?: (marker: Marker) => void;
};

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
  map.on("idle", sync);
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
      const marker = new maplibre.Marker({ element: pin(properties) }).setLngLat(spot.geometry.coordinates).addTo(map);
      options.onMarker(marker, spot);
      markers.set(id, marker);
    }
    // During a theme change the replacement source briefly has no tiles.
    if (!map.getSource("spots") || !map.isSourceLoaded("spots")) return;
    for (const [id, marker] of markers) {
      if (shown.has(id)) continue;
      options.onRemove?.(marker);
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
  let image: HTMLImageElement | undefined;
  if (typeof properties.photo === "string") {
    image = document.createElement("img");
    image.src = properties.photo;
    image.alt = "";
    image.addEventListener("error", () => image?.remove());
  }
  const title = document.createElement("b");
  title.textContent = properties.title;
  const meta = document.createElement("span");
  meta.textContent = properties.meta;
  return { image, title, meta };
}
