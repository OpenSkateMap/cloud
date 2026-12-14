/** The map's pins and their card, shared by the city pages' stylesheet and the agents' spot map. */
export const pinStyles = `.pin { display: block; width: 44px; height: 44px; padding: 0; border: 3px solid #fff; border-radius: 50%; background: #ddd; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28); cursor: pointer; overflow: hidden; }
.pin img { display: block; width: 100%; height: 100%; object-fit: cover; }
.pin svg { display: block; width: 20px; height: 20px; margin: auto; }
.pin[data-kind] { display: flex; align-items: center; justify-content: center; }
.pin[data-kind="street"] { background: #f5520a; color: #16130f; }
.pin[data-kind="plaza"] { background: #e7e1d6; color: #16130f; }
.pin[data-kind="park"] { background: #6b797d; color: #f1ede5; }
.pin[data-kind="diy"] { background: #23201c; color: #f5520a; }`;

/** The kinds' dark tiles, each rule under `scope` (a media query's indent, or a theme selector). */
export const darkPinStyles = (scope: string) =>
  [
    `${scope}.pin[data-kind="street"] { background: #d94a0b; color: #120f0c; }`,
    `${scope}.pin[data-kind="plaza"] { background: #3a3631; color: #e7e1d6; }`,
    `${scope}.pin[data-kind="park"] { background: #3e494b; color: #e7e1d6; }`,
    `${scope}.pin[data-kind="diy"] { background: #171513; color: #f5520a; }`,
  ].join("\n");

export const pinCardStyles = `.pin-card { display: block; width: 200px; color: #111; text-decoration: none; font: 15px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.pin-card img { display: block; width: 100%; height: 120px; object-fit: cover; border-radius: 8px; margin: 0 0 8px; }
.pin-card b { display: block; }
.pin-card span { display: block; color: #6b6b6b; font-size: 13px; }
.maplibregl-popup-content { border-radius: 14px; padding: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2); }`;
