import { site } from "../site/site.ts";

/** What the Worker's pins.json carries for each spot (`src/cities.ts`) and the map's script draws. */
export type PinProperties = { id: string; title: string; meta: string; pin: string | null; photo: string | null; kind: "street" | "park" | "diy" | "plaza" };
export type PinFeature = { type: "Feature"; geometry: { type: "Point"; coordinates: [number, number] }; properties: PinProperties };
export type Pins = { type: "FeatureCollection"; features: PinFeature[] };

// The width the app's spot cards load at 2x, so the site reuses variants that already count against the transformations cap.
export const photoURL = (key: string) => `${site.photos}/cdn-cgi/image/width=720,fit=cover,format=auto/${key}`;
// The app's map pin at 2x, for the same reason.
export const pinURL = (key: string) => `${site.photos}/cdn-cgi/image/width=96,fit=cover,format=auto/${key}`;
