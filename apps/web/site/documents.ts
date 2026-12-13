// The legal, support and AI agents pages, rendered from content/*.md by buildPages and listed in the landing's sitemap.
export const documents = [
  { slug: "privacy", title: "Privacy Policy", description: "OpenSkateMap's privacy policy.", note: "What OpenSkateMap keeps, and why" },
  { slug: "terms", title: "Terms of Use", description: "OpenSkateMap's terms of use.", note: "The rules for using OpenSkateMap" },
  { slug: "support", title: "Support", description: "Help with OpenSkateMap, and how to reach us.", note: "Questions about OpenSkateMap" },
  {
    slug: "agents",
    title: "Use OpenSkateMap with AI agents",
    description: "Connect Claude, ChatGPT, Codex, Cursor or Grok to OpenSkateMap: the address, the tools and how to allow or disconnect one.",
    note: "Find and add skate spots from your AI agent",
  },
] as const;
