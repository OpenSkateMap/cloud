// The city pages' map, loaded only there: MapLibre from our own origin with OpenFreeMap's tiles.
import type { GeoJSONSource, LngLatLike, Map as MapLibreMap, Marker } from "maplibre-gl";
import type { PinProperties, Pins } from "./pins.ts";

type Library = typeof import("maplibre-gl");


const container = document.getElementById("map");
const pinsURL = container?.dataset.pins;
if (container && pinsURL) {
  start(container, pinsURL).catch((error: unknown) => {
    container.hidden = true;
    console.error("The map couldn't load", error);
  });
}

async function start(container: HTMLElement, pinsURL: string) {
  const [maplibre, pins] = await Promise.all([
    // A URL beside this module, not bundled: MapLibre finds its worker next to itself.
    import(new URL("./maplibre-gl.mjs", import.meta.url).href) as Promise<Library>,
    fetch(pinsURL).then(async (response) => {
      if (!response.ok) throw new Error(`Pins answered ${response.status}`);
      return (await response.json()) as Pins;
    }),
  ]);
  if (pins.features.length === 0) return;
  container.hidden = false;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const bounds = new maplibre.LngLatBounds();
  for (const feature of pins.features) bounds.extend(feature.geometry.coordinates);
  const map = new maplibre.Map({
    container,
    style: `https://tiles.openfreemap.org/styles/${dark ? "dark" : "positron"}`,
    bounds,
    fitBoundsOptions: { padding: 56, maxZoom: 14 },
    cooperativeGestures: true,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
  map.on("load", () => {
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
    map.on("click", "clusters", async (event) => {
      const cluster = event.features?.[0];
      const clusterId: unknown = cluster?.properties.cluster_id;
      if (!cluster || typeof clusterId !== "number" || cluster.geometry.type !== "Point") return;
      const zoom = await map.getSource<GeoJSONSource>("spots")?.getClusterExpansionZoom(clusterId);
      map.easeTo({ center: cluster.geometry.coordinates as LngLatLike, zoom: zoom ?? map.getZoom() + 2 });
    });
    map.on("mouseenter", "clusters", () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", "clusters", () => (map.getCanvas().style.cursor = ""));
    const sync = syncMarkers(maplibre, map);
    map.on("data", (event) => {
      if (event.dataType === "source" && "sourceId" in event && event.sourceId === "spots") sync();
    });
    map.on("moveend", sync);
  });
}

/** The spots outside clusters as photo pins; each opens a small card that links to the spot. */
function syncMarkers(maplibre: Library, map: MapLibreMap) {
  const markers = new globalThis.Map<string, Marker>();
  return () => {
    const shown = new Set<string>();
    for (const feature of map.querySourceFeatures("spots")) {
      if (feature.properties.cluster || feature.geometry.type !== "Point") continue;
      const properties = feature.properties as PinProperties;
      shown.add(properties.id);
      if (markers.has(properties.id)) continue;
      const popup = new maplibre.Popup({ offset: 26, closeButton: false, maxWidth: "240px" }).setDOMContent(card(properties));
      const marker = new maplibre.Marker({ element: pin(properties) }).setLngLat(feature.geometry.coordinates as LngLatLike).setPopup(popup).addTo(map);
      markers.set(properties.id, marker);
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
    button.append(glyph(properties.kind));
  }
  return button;
}

/** A spot without a photo: its kind's mark on the kind's tile colours (the page's stylesheet), as the app draws it. */
const glyphs: Record<PinProperties["kind"], { stroke?: string; fill?: string }> = {
  street: { stroke: "M7 3 5 21M17 3l2 18M12 4v3M12 10.5v3M12 17v3" },
  park: { stroke: "M3 10.5c1 1.6 2.2 2.2 3.6 2.2h10.8c1.4 0 2.6-.6 3.6-2.2", fill: "M5.4 16.5a1.9 1.9 0 1 0 3.8 0 1.9 1.9 0 1 0-3.8 0ZM14.8 16.5a1.9 1.9 0 1 0 3.8 0 1.9 1.9 0 1 0-3.8 0Z" },
  diy: { stroke: "M13 11 5 19", fill: "M9.5 7.5 14 3l7 7-2.2 2.2-2.6-1.4-2.5 2.5z" },
  plaza: { fill: "M12 3.5 21 8.5H3zM5 10.5h3v7H5zM10.5 10.5h3v7h-3zM16 10.5h3v7h-3zM3 19h18v2H3z" },
};

function glyph(kind: PinProperties["kind"]) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const { stroke, fill } = glyphs[kind];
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
    svg.append(path);
  }
  return svg;
}

function card(properties: PinProperties) {
  const link = document.createElement("a");
  link.className = "pin-card";
  link.href = `/spots/${encodeURIComponent(properties.id)}`;
  if (typeof properties.photo === "string") {
    const image = document.createElement("img");
    image.src = properties.photo;
    image.alt = "";
    link.append(image);
  }
  const title = document.createElement("b");
  title.textContent = properties.title;
  const meta = document.createElement("span");
  meta.textContent = properties.meta;
  link.append(title, meta);
  return link;
}
