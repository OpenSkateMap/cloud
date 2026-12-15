import { z } from "zod";
import { faqs, features, hero, home, screenFile, screens, screenSize, screenWidths } from "../site/home.ts";
import { backLink, escapeHTML, layout, type ShareImage } from "../site/layout.ts";
import { site } from "../site/site.ts";
import { kindTitles, spotKinds } from "../site/spot-card-layout.ts";
import { photoURL, pinURL, type Pins } from "../map/pins.ts";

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

const installCall = `<section class="cta">
<h2>Find them on the map</h2>
<p>${site.name} is free on iPhone. Open a spot to see where it is and get directions.</p>
<p><a class="button" href="${site.appStore}">Get it on the App Store</a></p>
</section>`;

function photoSpot(spot: GuideSpot & { cover: NonNullable<GuideSpot["cover"]> }) {
  return `<li><a href="/spots/${escapeHTML(spot.id)}"><img src="${escapeHTML(photoURL(spot.cover.key))}" width="360" height="360" loading="lazy" decoding="async" alt="${escapeHTML(spot.title)}"><b>${escapeHTML(spot.title)}</b><span>${escapeHTML(spotLine(spot))}</span></a></li>`;
}

const textSpot = (spot: GuideSpot) =>
  `<li><a href="/spots/${escapeHTML(spot.id)}"><b>${escapeHTML(spot.title)}</b><span>${escapeHTML(spotLine(spot))}</span></a></li>`;

export const allPinsPath = "/cities/pins.json";

const cityRow = (city: CityGuideSummary) =>
  `<li><a href="${cityPath(escapeHTML(city.slug))}"><b>${escapeHTML(city.name)}</b><span>${escapeHTML(`${countryName(city.countryCode)} · ${spotCount(city.spotCount)}`)}</span></a></li>`;

const busiestCount = 6;

/** Where the home page's cities go: the Worker fills it from the API, and the page stands without them. */
export const citiesSlot = "<!-- cities -->";

export function homeCities(cities: readonly CityGuideSummary[]) {
  if (cities.length === 0) return "";
  const busiest = cities.toSorted((a, b) => b.spotCount - a.spotCount).slice(0, busiestCount);
  return `<h2 class="label">Cities</h2>
<ul class="places">
${busiest.map(cityRow).join("\n")}
</ul>
<a class="all" href="/cities">${cities.length > busiest.length ? `All ${cities.length} cities` : "All cities"}</a>`;
}

const boundariesNote = `City boundaries © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> (<a href="https://opendatacommons.org/licenses/odbl/">ODbL</a>, <a href="${site.api}/v1/cities/boundaries">download</a>).`;

export function homePage(card: ShareImage) {
  const url = `${site.origin}/`;
  const shots = screens
    .map(({ name, alt }) => `<img src="/${screenFile(name, screenWidths[0])}" srcset="${screenWidths.map((width) => `/${screenFile(name, width)} ${width / screenWidths[0]}x`).join(", ")}" width="${screenSize.width}" height="${screenSize.height}" loading="lazy" decoding="async" alt="${escapeHTML(alt)}">`)
    .join("\n");
  return layout({
    title: home.title,
    description: home.description,
    url,
    card,
    markdownTwin: "/index.md",
    map: allPinsPath,
    analytics: true,
    footnote: boundariesNote,
    jsonLd: {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", name: site.name, url, description: home.description, inLanguage: "en" },
        {
          "@type": "MobileApplication",
          name: site.name,
          url,
          description: home.description,
          operatingSystem: "iOS",
          applicationCategory: "SportsApplication",
          offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
          installUrl: site.appStore,
          image: `${site.origin}/apple-touch-icon.png`,
          screenshot: screens.map(({ name }) => `${site.origin}/${screenFile(name, screenWidths[1])}`),
        },
        {
          "@type": "FAQPage",
          mainEntity: faqs.map((faq) => ({
            "@type": "Question",
            name: faq.question,
            acceptedAnswer: { "@type": "Answer", text: faq.link ? `${faq.answer} ${faq.link.text}: ${new URL(faq.link.path, site.origin).href}` : faq.answer },
          })),
        },
      ],
    },
    body: `<div class="hero">
<h1>${hero.headline}</h1>
<p class="lede">${hero.lede}</p>
<p class="actions"><a class="button" href="${site.appStore}">Get the App</a><a class="button quiet" href="${site.github}">GitHub</a></p>
<p class="fine">Free for iPhone and iPad</p>
</div>
${citiesSlot}
<h2 class="label">In the app</h2>
<div class="shots">
${shots}
</div>
<h2 class="label">What it does</h2>
<ul class="facts">
${features.map(({ title, text }) => `<li><b>${escapeHTML(title)}</b>${escapeHTML(text)}</li>`).join("\n")}
</ul>
<h2 class="label" id="faq">Questions</h2>
<div class="faq">
${faqs.map((faq) => `<details><summary>${escapeHTML(faq.question)}</summary><p>${escapeHTML(faq.answer)}${faq.link ? ` <a href="${escapeHTML(faq.link.path)}">${escapeHTML(faq.link.text)}</a>.` : ""}</p></details>`).join("\n")}
</div>`,
  });
}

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
      ? `${withPhotos.length > 0 ? '<h2 class="label">More spots</h2>\n' : ""}<ul class="places">\n${withoutPhotos.map(textSpot).join("\n")}\n</ul>`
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
    map: `${cityPath(guide.slug)}/pins.json`,
    body: `${backLink("/cities", "Cities")}
<h1>Skate spots in ${name}</h1>
<p class="meta">${escapeHTML(count)} in ${name}, ${escapeHTML(countryName(guide.countryCode))}, each checked by a local who skates the city.</p>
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
    map: allPinsPath,
    body: `${backLink("/", site.name)}
<h1>Skate spots by city</h1>
<p class="meta">Every city on ${site.name}, each checked by a local who skates it.</p>
<ul class="places">
${cities.map(cityRow).join("\n")}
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
