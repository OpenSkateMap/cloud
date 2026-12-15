/** The cities whose page opens on its name among six inflatable things it's known for (`site/art/<slug>/<n>.webp`, square, transparent). */
export const cityArt: ReadonlySet<string> = new Set(["istanbul", "saint-petersburg", "moscow", "london", "paris", "tokyo", "seoul", "hong-kong", "shanghai", "taipei"]);

export const artThings = [1, 2, 3, 4, 5, 6] as const;
export const artSize = 360;
export const artFile = (slug: string, thing: (typeof artThings)[number]) => `art/${slug}/${thing}.webp`;
