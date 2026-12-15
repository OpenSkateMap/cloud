import { z } from "zod";
import { artFile, artSize, cityArt } from "../site/art.ts";
import { backLink, escapeHTML, layout } from "../site/layout.ts";
import { site } from "../site/site.ts";
import { kindTitles, spotKinds } from "../site/spot-card-layout.ts";
import { type Glyph, glyphs, photoURL, pinURL, type Pins } from "../map/pins.ts";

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
        kind: pin.kind,
      },
    })),
  };
}

const spotLine = (spot: GuideSpot) => [kindTitles[spot.kind], spot.obstacles.join(", ")].filter(Boolean).join(" · ");

function glyphSVG({ stroke, fill }: Glyph) {
  const paths = [stroke ? `<path d="${stroke}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>` : "", fill ? `<path d="${fill}" fill="currentColor" fill-rule="evenodd"/>` : ""];
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths.join("")}</svg>`;
}

// One row per spot, as the app lists a collection: its photo at the map pin's size, or its kind's tile without one.
function spotRow(spot: GuideSpot) {
  const thumb = spot.cover
    ? `<img class="thumb" src="${escapeHTML(pinURL(spot.cover.key))}" width="56" height="56" loading="lazy" decoding="async" alt="">`
    : `<span class="thumb" data-kind="${spot.kind}">${glyphSVG(glyphs[spot.kind])}</span>`;
  return `<li><a href="/spots/${escapeHTML(spot.id)}">${thumb}<span class="text"><b>${escapeHTML(spot.title)}</b><span>${escapeHTML(spotLine(spot))}</span></span></a></li>`;
}

export const allPinsPath = "/cities/pins.json";

const cityRow = (city: CityGuideSummary) =>
  `<li><a href="${cityPath(escapeHTML(city.slug))}"><b>${escapeHTML(city.name)}</b><span>${escapeHTML(`${countryName(city.countryCode)} · ${spotCount(city.spotCount)}`)}</span></a></li>`;

export function cityPage(guide: CityGuide) {
  const url = `${site.origin}${cityPath(guide.slug)}`;
  const name = escapeHTML(guide.name);
  const count = spotCount(guide.spots.length);
  const cover = guide.spots.find((spot) => spot.cover);
  const back = backLink("/cities", "Cities");
  const meta = `<p class="meta">${escapeHTML(`${count} · ${countryName(guide.countryCode)}`)}</p>`;
  const title = `<h1>Skate spots in ${name}</h1>\n${meta}`;
  const head = cityArt.has(guide.slug)
    ? `${back}
<header class="cover art">
<img src="/${artFile(guide.slug)}" width="${artSize.width}" height="${artSize.height}" alt="">
<div class="title">
<h1><span>Skate spots in</span> ${name}</h1>
${meta}
</div>
</header>`
    : cover?.cover
      ? `<header class="cover">
<img src="${escapeHTML(photoURL(cover.cover.key))}" width="720" height="540" alt="${escapeHTML(cover.title)}">
${back}
<div class="title">
${title}
</div>
</header>`
      : `${back}\n${title}`;
  return layout({
    title: `${guide.name} Skate Spots: Street Spots Map | ${site.name}`,
    description: `${count} in ${guide.name} with photos and what's there to skate. A local who skates ${guide.name} checks every one. Free on iPhone.`,
    url,
    card: cover?.cover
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
    map: `${cityPath(guide.slug)}/pins.json`,
    body: `${head}
<p class="note">Each spot is checked by a local who skates ${name}. Open one in the app to see where it is and get directions.</p>
<ul class="list">
${guide.spots.map(spotRow).join("\n")}
</ul>`,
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
    map: allPinsPath,
    body: `${backLink("/", site.name)}
<h1>Skate spots by city</h1>
<p class="meta">Every city on ${site.name}, each checked by a local who skates it.</p>
<ul class="places">
${cities.map(cityRow).join("\n")}
</ul>`,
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
