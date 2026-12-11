import { z } from "zod";
import { escapeHTML, layout } from "../site/layout.ts";
import { site } from "../site/site.ts";
import { kindColors, kindTitles, spotKinds } from "../site/spot-card-layout.ts";
import type { Pins } from "../map/pins.ts";

const CoverSchema = z.object({ key: z.string(), width: z.int(), height: z.int(), thumbhash: z.string() });

const CityGuideSummarySchema = z.object({ slug: z.string(), name: z.string(), countryCode: z.string(), spotCount: z.int() });
export type CityGuideSummary = z.infer<typeof CityGuideSummarySchema>;

const point = { latitude: z.number(), longitude: z.number() };

const PinSchema = z.object({ id: z.string(), title: z.string(), kind: z.enum(spotKinds), cover: CoverSchema.nullable(), ...point });
type Pin = z.infer<typeof PinSchema>;

const CityGuideSchema = z.object({
  slug: z.string(),
  name: z.string(),
  countryCode: z.string(),
  spots: z.array(PinSchema.extend({ obstacles: z.array(z.string()) })),
});
export type CityGuide = z.infer<typeof CityGuideSchema>;
type GuideSpot = CityGuide["spots"][number];

export const CityGuidesEnvelopeSchema = z.object({ ok: z.literal(true), data: z.object({ cities: z.array(CityGuideSummarySchema) }) });
export const CityGuideEnvelopeSchema = z.object({ ok: z.literal(true), data: CityGuideSchema });
export const SpotPinsEnvelopeSchema = z.object({ ok: z.literal(true), data: z.object({ pins: z.array(PinSchema) }) });

export const citySlugPattern = /^[a-z0-9-]{1,64}$/;

export const cityPath = (slug: string) => `/cities/${slug}`;

// The width the app's spot cards load at 2x, so the site reuses variants that already count against the transformations cap.
const photoURL = (key: string) => `${site.photos}/cdn-cgi/image/width=720,fit=cover,format=auto/${key}`;
// The app's map pin at 2x, for the same reason.
const pinURL = (key: string) => `${site.photos}/cdn-cgi/image/width=96,fit=cover,format=auto/${key}`;
const shareURL = (key: string) => `${site.photos}/cdn-cgi/image/width=1200,height=630,fit=cover,format=jpeg/${key}`;

const regions = new Intl.DisplayNames(["en"], { type: "region" });
const countryName = (code: string) => {
  try {
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
};

const spotCount = (count: number) => (count === 1 ? "1 spot" : `${count} spots`);

/** The map's pins as GeoJSON, with every URL made here so the map's script only draws. */
export function pinsGeoJSON(pins: readonly (Pin & { obstacles?: readonly string[] })[]): Pins {
  return {
    type: "FeatureCollection",
    features: pins.map((pin) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [pin.longitude, pin.latitude] },
      properties: {
        id: pin.id,
        title: pin.title,
        meta: [kindTitles[pin.kind], pin.obstacles?.join(", ")].filter(Boolean).join(" · "),
        pin: pin.cover ? pinURL(pin.cover.key) : null,
        photo: pin.cover ? photoURL(pin.cover.key) : null,
        color: kindColors[pin.kind],
      },
    })),
  };
}

const mapSection = (pinsPath: string) => `<div class="map" id="map" data-pins="${escapeHTML(pinsPath)}" hidden></div>`;

const spotLine = (spot: GuideSpot) => [kindTitles[spot.kind], spot.obstacles.join(", ")].filter(Boolean).join(" · ");

const installCall = `<section class="cta">
<h2>Find them on the map</h2>
<p>${site.name} is free on iPhone. Open a spot to see where it is and get directions.</p>
<p><a class="button" href="${site.testFlight}">Join on TestFlight</a></p>
</section>`;

function photoSpot(spot: GuideSpot & { cover: NonNullable<GuideSpot["cover"]> }) {
  return `<li><a href="/spots/${escapeHTML(spot.id)}"><img src="${escapeHTML(photoURL(spot.cover.key))}" width="360" height="360" loading="lazy" decoding="async" alt="${escapeHTML(spot.title)}"><b>${escapeHTML(spot.title)}</b><span>${escapeHTML(spotLine(spot))}</span></a></li>`;
}

const textSpot = (spot: GuideSpot) =>
  `<li><a href="/spots/${escapeHTML(spot.id)}"><b>${escapeHTML(spot.title)}</b><span>${escapeHTML(spotLine(spot))}</span></a></li>`;

export function cityPage(guide: CityGuide) {
  const url = `${site.origin}${cityPath(guide.slug)}`;
  const name = escapeHTML(guide.name);
  const withPhotos = guide.spots.flatMap((spot) => (spot.cover ? [{ ...spot, cover: spot.cover }] : []));
  const withoutPhotos = guide.spots.filter((spot) => !spot.cover);
  const count = spotCount(guide.spots.length);
  const cover = withPhotos[0];
  const grid = withPhotos.length > 0 ? `<ul class="spots">\n${withPhotos.map(photoSpot).join("\n")}\n</ul>` : "";
  const list =
    withoutPhotos.length > 0
      ? `${withPhotos.length > 0 ? "<h2>More spots</h2>\n" : ""}<ul class="places">\n${withoutPhotos.map(textSpot).join("\n")}\n</ul>`
      : "";
  return layout({
    title: `${guide.name} Skate Spots: Street Spots Map | ${site.name}`,
    description: `${count} in ${guide.name} with photos and what's there to skate. A local who skates ${guide.name} checks every one. Free on iPhone.`,
    url,
    card: cover
      ? { url: shareURL(cover.cover.key), alt: `${cover.title}, a skate spot in ${guide.name}` }
      : { url: `${site.origin}/apple-touch-icon.png`, alt: site.name, width: 180, height: 180 },
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: `Skate spots in ${guide.name}`,
      url,
      numberOfItems: guide.spots.length,
      itemListElement: guide.spots.map((spot, index) => ({ "@type": "ListItem", position: index + 1, name: spot.title, url: `${site.origin}/spots/${spot.id}` })),
    },
    map: true,
    body: `<p class="back"><a href="/cities">← All cities</a></p>
<h1>Skate spots in ${name}</h1>
<p class="meta">${escapeHTML(count)} in ${name}, ${escapeHTML(countryName(guide.countryCode))}, each checked by a local who skates the city.</p>
${mapSection(`${cityPath(guide.slug)}/pins.json`)}
${grid}
${list}
${installCall}`,
  });
}

export function citiesPage(cities: CityGuideSummary[]) {
  const url = `${site.origin}/cities`;
  return layout({
    title: `Skate Spots by City | ${site.name}`,
    description: `Street skate spots in ${cities.length} cities, with photos and what's there to skate. A local who skates each city checks every spot.`,
    url,
    card: { url: `${site.origin}/apple-touch-icon.png`, alt: site.name, width: 180, height: 180 },
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: "Skate spots by city",
      url,
      numberOfItems: cities.length,
      itemListElement: cities.map((city, index) => ({ "@type": "ListItem", position: index + 1, name: `Skate spots in ${city.name}`, url: `${site.origin}${cityPath(city.slug)}` })),
    },
    map: true,
    body: `<h1>Skate spots by city</h1>
<p class="meta">Every city on ${site.name}, each checked by a local who skates it.</p>
${mapSection("/cities/pins.json")}
<ul class="places">
${cities.map((city) => `<li><a href="${cityPath(escapeHTML(city.slug))}"><b>${escapeHTML(city.name)}</b><span>${escapeHTML(`${countryName(city.countryCode)} · ${spotCount(city.spotCount)}`)}</span></a></li>`).join("\n")}
</ul>
${installCall}`,
  });
}

export function citiesSitemap(cities: CityGuideSummary[]) {
  const urls = [`${site.origin}/cities`, ...cities.map((city) => `${site.origin}${cityPath(city.slug)}`)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((url) => `<url><loc>${escapeHTML(url)}</loc></url>`).join("\n")}
</urlset>
`;
}
