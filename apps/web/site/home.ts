/** The landing page's title and description: its <head>, share tags, JSON-LD and the agents' text all say these. */
export const home = {
  title: "Skate Spots Map: Street Spots in Your City | OpenSkateMap",
  description: "A free iPhone map of street skate spots, with photos and what's there to skate. A local who skates each city checks every spot.",
} as const;

export type FAQ = { question: string; answer: string; link?: { text: string; path: string } };

/** The landing's questions: its FAQ section, FAQPage JSON-LD and the agents' text. Facts from the app and these docs only. */
export const faqs: readonly FAQ[] = [
  { question: "Is OpenSkateMap free?", answer: "Yes. Every spot and every feature is free, with no ads." },
  { question: "Which cities does it cover?", answer: "Any city where skaters have added street spots, and more as they add them.", link: { text: "See every city", path: "/cities" } },
  { question: "How do spots get on the map?", answer: "Skaters add them from the app. A curator who skates that city checks each one and approves it, fixes it or turns it down." },
  { question: "Can I add a spot?", answer: "Yes. Add it from where you’re standing with a photo and what’s there to skate, and you’ll hear when it’s on the map." },
  { question: "Is it on Android?", answer: "No. OpenSkateMap is for iPhone and iPad." },
  { question: "Is it open source?", answer: "Yes. The app and the server are built in the open.", link: { text: "See the code on GitHub", path: "https://github.com/OpenSkateMap" } },
  { question: "What happens to my data?", answer: "We keep your account, what you add and usage analytics you can turn off in your profile. Your location stays on your phone.", link: { text: "Read the privacy policy", path: "/privacy" } },
];

export const hero = {
  headline: "All over town",
  lede: "The street skate spots in your city on one map, with photos, what’s there to skate and how it is right now. Added by skaters, checked by locals who skate them.",
} as const;

/** What the app does: the home page's list and its Markdown twin. */
export const features: readonly { title: string; text: string }[] = [
  { title: "One map of street spots.", text: "Spots live in Instagram stories, old video parts and someone's DMs. OpenSkateMap puts them on one map, each with photos, what's there to skate and the clips filmed at it." },
  { title: "How a spot is right now.", text: "Locals mark a spot skateable, knobbed, busty or demolished, so you don't push across town for nothing." },
  { title: "Checked by locals.", text: "Every new spot and every change goes past a curator who skates that city. They approve it, fix it or turn it down, with a reason you can read." },
  { title: "Add what's missing.", text: "Add a spot from where you're standing, with a photo, and hear when it's on the map." },
  { title: "Lists for every trip.", text: "Save spots to a list and share it. Private spots stay between the people you pick." },
  { title: "Free, no ads.", text: "Every spot and every feature is free, and the map works offline." },
];

/** The app's screens on the home page, resized by `buildPages` into `/media/`. */
export const screens = [
  { name: "discover", alt: "The map in OpenSkateMap with spot photos on it in Paris" },
  { name: "spot", alt: "Place de la République in OpenSkateMap: photo, obstacles, address and Directions" },
  { name: "new-spot", alt: "New Spot in OpenSkateMap filled in for Kulturforum, Berlin" },
  { name: "review", alt: "A curator’s review queue in OpenSkateMap with Approve and Reject" },
  { name: "collection", alt: "A shared collection of spots in OpenSkateMap" },
] as const;

export const screenWidths = [276, 552] as const;
export const screenSize = { width: 138, height: 300 } as const;
export const screenFile = (name: (typeof screens)[number]["name"], width: (typeof screenWidths)[number]) => `media/${name}-${width}.webp`;
export const iconFile = "media/icon-96.webp";
