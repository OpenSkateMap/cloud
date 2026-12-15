// The map behind the cities index and the city pages: MapLibre from our own origin with OpenFreeMap's tiles. It draws every public
// spot, shows the one picked as a card in the page's panel, and moves between these pages without leaving the map.
import type { Map as MapLibreMap, PaddingOptions } from "maplibre-gl";
import type { PinFeature, Pins } from "./pins.ts";
import { openFreeMapStyle, pinsBounds, showSpots } from "./spot-layer.ts";

type Library = typeof import("maplibre-gl");

const allPinsPath = "/cities/pins.json";
const mapPagePath = /^\/cities(?:\/[a-z0-9-]{1,64})?$/;
const spotPagePath = /^\/spots\/([\w-]{1,64})$/;
const wide = matchMedia("(min-width: 760px)");
const dark = matchMedia("(prefers-color-scheme: dark)").matches;

const requests = new Map<string, Promise<Pins>>();
function fetchPins(path: string) {
  let request = requests.get(path);
  if (!request) {
    request = fetch(path).then(async (response) => {
      if (!response.ok) throw new Error(`Pins answered ${response.status}`);
      return (await response.json()) as Pins;
    });
    requests.set(path, request);
    request.catch(() => requests.delete(path));
  }
  return request;
}

// The basemap's greys, warmed: land, water and green as a street map has them.
type PaintProperty = Parameters<MapLibreMap["setPaintProperty"]>[1];
const tints: readonly (readonly [layer: string, property: PaintProperty, light: string, dark: string | null])[] = [
  ["background", "background-color", "#f2efe9", null],
  ["landuse_residential", "fill-color", "#f2efe9", null],
  ["road_area_pier", "fill-color", "#f2efe9", null],
  ["road_pier", "line-color", "#f2efe9", null],
  ["building", "fill-color", "#e9e5dc", null],
  ["building", "fill-outline-color", "#dedad0", null],
  ["water", "fill-color", "#b4d6f1", "#15304a"],
  ["waterway", "line-color", "#b4d6f1", "#15304a"],
  ["park", "fill-color", "#d3e8c8", null],
  ["landuse_park", "fill-color", "#d3e8c8", "#17281d"],
  ["landcover_wood", "fill-color", "#cfe5c4", "#17281d"],
  ["highway_path", "line-color", "#ffffff", null],
  ["highway_minor", "line-color", "#ffffff", null],
];

function tint(map: MapLibreMap) {
  for (const [layer, property, light, night] of tints) {
    const color = dark ? night : light;
    if (color && map.getLayer(layer)) map.setPaintProperty(layer, property, color);
  }
}

function icon(path: string) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(namespace, "path");
  line.setAttribute("d", path);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "2");
  line.setAttribute("stroke-linecap", "round");
  svg.append(line);
  return svg;
}

function placeCard({ properties }: PinFeature, close: () => void) {
  const card = document.createElement("section");
  card.className = "place";
  if (properties.photo) {
    const photo = document.createElement("img");
    photo.src = properties.photo;
    photo.alt = "";
    photo.addEventListener("error", () => photo.remove());
    card.append(photo);
  }
  const title = document.createElement("h2");
  title.textContent = properties.title;
  title.tabIndex = -1;
  const meta = document.createElement("p");
  meta.className = "meta";
  meta.textContent = properties.meta;
  const open = document.createElement("a");
  open.className = "button";
  open.href = `/spots/${encodeURIComponent(properties.id)}`;
  open.textContent = "Open in app";
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "close";
  dismiss.setAttribute("aria-label", "Close");
  dismiss.append(icon("M2 2l10 10M12 2 2 12"));
  dismiss.addEventListener("click", close);
  card.append(title, meta, open, dismiss);
  return { card, title };
}

async function start(container: HTMLElement, panel: HTMLElement, sheet: HTMLElement) {
  const [maplibre, pins] = await Promise.all([
    // A URL beside this module, not bundled: MapLibre finds its worker next to itself.
    import(new URL("./maplibre-gl.mjs", import.meta.url).href) as Promise<Library>,
    fetchPins(container.dataset.pins ?? allPinsPath),
  ]);
  const spots = new Map(pins.features.map((spot) => [spot.properties.id, spot]));

  // The spots a page lists, found among the pins already drawn, so a page needs no request of its own to frame
  // them. Its rows also say what's there to skate, which the pins leave out.
  function listed(page: ParentNode): Pins {
    const features: PinFeature[] = [];
    for (const row of page.querySelectorAll(".list a")) {
      const id = spotPagePath.exec(row.getAttribute("href") ?? "")?.[1];
      const spot = id === undefined ? undefined : spots.get(id);
      if (!spot) continue;
      const meta = row.querySelector(".text span")?.textContent;
      const feature = meta ? { ...spot, properties: { ...spot.properties, meta } } : spot;
      spots.set(spot.properties.id, feature);
      features.push(feature);
    }
    return features.length > 0 ? { type: "FeatureCollection", features } : pins;
  }

  // The sheet covers part of the map: beside it on a wide screen, over its lower half on a phone.
  const padding = (): PaddingOptions => {
    const box = sheet.getBoundingClientRect();
    return wide.matches ? { top: 0, right: 0, bottom: 0, left: box.right } : { top: 0, right: 0, left: 0, bottom: Math.max(0, innerHeight - box.top - scrollY) };
  };
  const frame = { padding: wide.matches ? 64 : 36, maxZoom: 14 };
  const shown = listed(panel);

  const map = new maplibre.Map({ container, style: openFreeMapStyle(dark), attributionControl: false });
  map.setPadding(padding());
  if (shown.features.length > 0) map.fitBounds(pinsBounds(maplibre, shown), { ...frame, animate: false });
  map.addControl(new maplibre.AttributionControl({ compact: true }), wide.matches ? "bottom-right" : "top-right");
  if (wide.matches) map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
  // MapLibre opens the compact attribution until the first drag.
  map.once("load", () => {
    const attribution = container.querySelector(".maplibregl-compact-show");
    attribution?.classList.remove("maplibregl-compact-show");
    attribution?.removeAttribute("open");
  });
  map.on("style.load", () => tint(map));
  wide.addEventListener("change", () => map.setPadding(padding()));

  const pinElements = new Map<string, HTMLElement>();
  let selected: string | undefined;
  // What had focus when a spot was picked, to hand it back when its card closes.
  let opener: HTMLElement | undefined;

  function select(id: string | undefined, reveal = false) {
    if (selected) pinElements.get(selected)?.setAttribute("aria-pressed", "false");
    panel.querySelector(".place")?.remove();
    const spot = id === undefined ? undefined : spots.get(id);
    selected = spot?.properties.id;
    if (!spot) {
      delete panel.dataset.place;
      return;
    }
    pinElements.get(spot.properties.id)?.setAttribute("aria-pressed", "true");
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) opener = document.activeElement;
    const { card, title } = placeCard(spot, () => {
      const back = opener?.isConnected ? opener : pinElements.get(spot.properties.id);
      select(undefined);
      back?.focus({ preventScroll: true });
    });
    panel.prepend(card);
    panel.dataset.place = "";
    sheet.scrollTo({ top: 0 });
    if (!wide.matches) scrollTo({ top: 0 });
    title.focus({ preventScroll: true });
    if (reveal) map.easeTo({ center: spot.geometry.coordinates, zoom: Math.max(map.getZoom(), 15), duration: 700 });
  }

  showSpots(maplibre, map, pins, {
    dark: () => dark,
    onMarker: (marker, { properties }) => {
      const pin = marker.getElement();
      pin.dataset.id = properties.id;
      pin.setAttribute("aria-pressed", String(properties.id === selected));
      pin.addEventListener("click", (event) => {
        event.stopPropagation();
        select(properties.id);
      });
      pinElements.set(properties.id, pin);
    },
    onRemove: (marker) => {
      const { id } = marker.getElement().dataset;
      if (id) pinElements.delete(id);
    },
  });
  map.on("click", () => select(undefined));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && selected) panel.querySelector<HTMLElement>(".place .close")?.click();
  });

  // A page's HTML, asked for as soon as a link to it is pressed, hovered or focused, and kept while it's fresh, so the
  // tap that follows usually finds it already here.
  const pages = new Map<string, { at: number; html: Promise<string> }>();
  const freshFor = 120_000;
  function load(href: string) {
    const kept = pages.get(href);
    if (kept && Date.now() - kept.at < freshFor) return kept.html;
    const html = fetch(href, { headers: { Accept: "text/html" } }).then((response) => {
      if (!response.ok) throw new Error(`The page answered ${response.status}`);
      return response.text();
    });
    pages.set(href, { at: Date.now(), html });
    html.catch(() => pages.delete(href));
    return html;
  }

  const mapLink = (target: EventTarget | null) => {
    const link = target instanceof Element ? target.closest("a") : null;
    return link && !link.target && !link.hash && link.origin === location.origin && sheet.contains(link) && mapPagePath.test(link.pathname) ? link : null;
  };
  const expect = (event: Event) => {
    const link = mapLink(event.target);
    if (link) void load(link.href);
  };
  sheet.addEventListener("pointerdown", expect);
  sheet.addEventListener("focusin", expect);
  let hovering: ReturnType<typeof setTimeout> | undefined;
  sheet.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(hovering);
    // Long enough that a pointer crossing the list asks for nothing.
    hovering = setTimeout(expect, 65, event);
  });

  let navigation = 0;

  // Another of the map's pages: its panel replaces this one and the map moves to its spots. Anything else is a page load.
  async function go(href: string, push: boolean, from?: HTMLElement) {
    const current = ++navigation;
    from?.setAttribute("data-loading", "");
    try {
      const page = new DOMParser().parseFromString(await load(href), "text/html");
      if (current !== navigation) return;
      const next = page.getElementById("panel");
      if (!next || !page.getElementById("map")) throw new Error("The page has no map");
      const there = listed(next);
      const swap = () => {
        select(undefined);
        panel.replaceChildren(...next.childNodes);
        document.title = page.title;
        sheet.scrollTo({ top: 0 });
        if (!wide.matches) scrollTo({ top: 0 });
        // The link that was followed is gone with the old panel: the new page's title takes the focus.
        const heading = panel.querySelector("h1");
        if (heading) {
          heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
        }
      };
      if (push) history.pushState(null, "", href);
      if ("startViewTransition" in document) document.startViewTransition(swap);
      else swap();
      if (there.features.length > 0) map.fitBounds(pinsBounds(maplibre, there), { ...frame, duration: 900 });
    } catch (error) {
      if (current !== navigation) return;
      console.error("The page couldn't load in place", error);
      location.assign(href);
    }
  }

  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (!link || link.target || link.origin !== location.origin || !sheet.contains(link)) return;
    const spot = spotPagePath.exec(link.pathname)?.[1];
    if (spot && spots.has(spot) && !link.closest(".place")) {
      event.preventDefault();
      select(spot, true);
    } else if (mapLink(link)) {
      event.preventDefault();
      void go(link.href, true, link);
    }
  });
  addEventListener("popstate", () => void go(location.href, false));
}

const container = document.getElementById("map");
const panel = document.getElementById("panel");
const sheet = panel?.parentElement;
if (container && panel && sheet) {
  start(container, panel, sheet).catch((error: unknown) => console.error("The map couldn't load", error));
}
