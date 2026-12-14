import { site } from "../site/site.ts";

/** What the Worker's pins.json carries for each spot (`src/cities.ts`) and the map's script draws. */
export type PinProperties = { id: string; title: string; meta: string; pin: string | null; photo: string | null; kind: "street" | "park" | "diy" | "plaza" };
export type PinFeature = { type: "Feature"; geometry: { type: "Point"; coordinates: [number, number] }; properties: PinProperties };
export type Pins = { type: "FeatureCollection"; features: PinFeature[] };

// The width the app's spot cards load at 2x, so the site reuses variants that already count against the transformations cap.
export const photoURL = (key: string) => `${site.photos}/cdn-cgi/image/width=720,fit=cover,format=auto/${key}`;
// The app's map pin at 2x, for the same reason.
export const pinURL = (key: string) => `${site.photos}/cdn-cgi/image/width=96,fit=cover,format=auto/${key}`;

export type Glyph = { stroke?: string; fill?: string };
export const glyphs: Record<PinProperties["kind"], Glyph> = {
  street: { stroke: "M7 3 5 21M17 3l2 18M12 4v3M12 10.5v3M12 17v3" },
  park: { stroke: "M3 10.5c1 1.6 2.2 2.2 3.6 2.2h10.8c1.4 0 2.6-.6 3.6-2.2", fill: "M5.4 16.5a1.9 1.9 0 1 0 3.8 0 1.9 1.9 0 1 0-3.8 0ZM14.8 16.5a1.9 1.9 0 1 0 3.8 0 1.9 1.9 0 1 0-3.8 0Z" },
  diy: { stroke: "M13 11 5 19", fill: "M9.5 7.5 14 3l7 7-2.2 2.2-2.6-1.4-2.5 2.5z" },
  plaza: { fill: "M12 3.5 21 8.5H3zM5 10.5h3v7H5zM10.5 10.5h3v7h-3zM16 10.5h3v7h-3zM3 19h18v2H3z" },
};
