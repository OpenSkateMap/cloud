/** The cities whose page opens on a drawn artwork (`site/art/<slug>.webp`, 3:2) instead of a spot's photo. */
export const cityArt: ReadonlySet<string> = new Set(["istanbul", "saint-petersburg", "moscow", "london", "paris", "tokyo", "seoul", "hong-kong", "shanghai", "taipei"]);

export const artSize = { width: 1536, height: 1024 } as const;
export const artFile = (slug: string) => `art/${slug}.webp`;
