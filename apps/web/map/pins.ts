/** What the Worker's pins.json carries for each spot (`src/cities.ts`) and the map's script draws. */
export type PinProperties = { id: string; title: string; meta: string; pin: string | null; photo: string | null; kind: "street" | "park" | "diy" | "plaza" };
export type PinFeature = { type: "Feature"; geometry: { type: "Point"; coordinates: [number, number] }; properties: PinProperties };
export type Pins = { type: "FeatureCollection"; features: PinFeature[] };
