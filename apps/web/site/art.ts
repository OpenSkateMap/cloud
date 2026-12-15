/** The cities whose page opens on a drawn artwork (`site/art/<slug>.webp`, 3:2) instead of a spot's photo: a painting with open sky in the middle, where the page writes the city's name. */
export const cityArt: ReadonlySet<string> = new Set(["istanbul", "saint-petersburg", "moscow", "london", "paris", "tokyo", "seoul", "hong-kong", "shanghai", "taipei"]);

export const artSize = { width: 1200, height: 800 } as const;
export const artFile = (slug: string) => `art/${slug}.webp`;
