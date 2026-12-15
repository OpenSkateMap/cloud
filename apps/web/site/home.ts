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
