// The city pages' map, loaded only there: MapLibre from our own origin with OpenFreeMap's tiles.
import type { Pins } from "./pins.ts";
import { cardContent, openFreeMapStyle, pinsBounds, showSpots } from "./spot-layer.ts";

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
  const map = new maplibre.Map({
    container,
    style: openFreeMapStyle(dark),
    bounds: pinsBounds(maplibre, pins),
    fitBoundsOptions: { padding: 56, maxZoom: 14 },
    cooperativeGestures: true,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
  showSpots(maplibre, map, pins, {
    dark: () => dark,
    onMarker: (marker, { properties }) => {
      const link = document.createElement("a");
      link.className = "pin-card";
      link.href = `/spots/${encodeURIComponent(properties.id)}`;
      const { image, title, meta } = cardContent(properties);
      if (image) link.append(image);
      link.append(title, meta);
      marker.setPopup(new maplibre.Popup({ offset: 26, maxWidth: "240px", closeButton: false, focusAfterOpen: false }).setDOMContent(link));
    },
  });
}
