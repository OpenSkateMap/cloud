// bun run scripts/share-images.ts [extra README header outputs…]
// Renders every share image in headless Chrome: the home page's (site/share/home.jpg) and the READMEs' header
// (.github/assets/hero.jpg) as one composition, the other pages' cards (site/share/<name>.jpg), and the parts the
// Worker composes each spot's card from (site/share/spot-card/*). Commit the images that changed.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ShareCard, sentence, shareCards, shareDirectory } from "../site/cards.ts";
import { escapeHTML } from "../site/layout.ts";
import { hero } from "../site/home.ts";
import { site } from "../site/site.ts";
import { kindColors, spotCardBrand, spotCardColumn, spotCardParts, spotCardSize as size, spotCardTile, spotKinds } from "../site/spot-card-layout.ts";

const root = path.join(import.meta.dirname, "..");
const assets = path.join(root, "site/assets");
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// The site's own type and colours, on a white card.
const cardStyle = (background: string) => `:root { --ink: #000; --dim: #555; --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: ${size.width}px; height: ${size.height}px; overflow: hidden; background: ${background}; font-family: var(--sans); color: var(--ink); -webkit-font-smoothing: antialiased; }
.brand { display: flex; align-items: center; gap: 14px; font-size: 30px; font-weight: 600; letter-spacing: -0.01em; }
.brand img { width: 52px; height: 52px; border-radius: 23%; }`;

const card = (style: string, body: string, background = "#fff") =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><style>${cardStyle(background)}\n${style}</style><body>${body}</body></html>`;

const brand = `<div class="brand"><img src="/__assets/icons/simple.png" alt="">${site.name}</div>`;

const legalCard = ({ title, note }: ShareCard) =>
  card(
    `main { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 26px; }
h1 { max-width: 760px; font-size: 104px; line-height: 1; font-weight: 700; letter-spacing: -0.035em; text-wrap: balance; }
p { max-width: 640px; font-size: 34px; color: var(--dim); text-wrap: balance; }
.pin { position: absolute; display: flex; flex-direction: column; align-items: center; gap: 8px; }
.pin img { object-fit: cover; border-radius: 26%; border: 5px solid #fff; box-shadow: 0 2px 4px rgba(0, 0, 0, 0.08), 0 30px 50px -16px rgba(0, 0, 0, 0.42); }
.pin b { font-size: 17px; font-weight: 700; color: #1c1c1e; }
.pin span { font-size: 15px; color: #6e6e73; margin-top: -6px; }
.p1 { left: 70px; top: 330px; transform: rotate(-7deg); }
.p2 { right: 70px; top: 300px; transform: rotate(6deg); }`,
    `<main>${brand}<h1>${escapeHTML(title)}</h1><p>${escapeHTML(sentence(note))}</p></main>
<figure class="pin p1"><img src="/__assets/spots/tile-republique.jpg" width="150" height="150" alt=""><b>Place de la République</b><span>Paris</span></figure>
<figure class="pin p2"><img src="/__assets/spots/tile-kulturforum.jpg" width="140" height="140" alt=""><b>Kulturforum</b><span>Berlin</span></figure>`,
  );

const heroPins = [
  { file: "tile-republique.jpg", name: "Place de la République", city: "Paris", at: "left: 60px; top: 70px", size: 124, turn: -7 },
  { file: "tile-brooklyn.jpg", name: "Brooklyn Banks", city: "New York", at: "left: 130px; top: 370px", size: 104, turn: 5 },
  { file: "tile-kulturforum.jpg", name: "Kulturforum", city: "Berlin", at: "right: 60px; top: 60px", size: 118, turn: 6 },
  { file: "tile-arc.jpg", name: "Arc de Triomf", city: "Barcelona", at: "right: 140px; top: 360px", size: 108, turn: -5 },
];

// The home page's card and the READMEs' header: the headline and lede over the app's map, among four spots.
const homeCard = () =>
  card(
    `main { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; text-align: center; padding-top: 64px; }
h1 { font-size: 72px; line-height: 1.05; font-weight: 700; letter-spacing: -0.035em; }
p { max-width: 640px; margin-top: 18px; font-size: 21px; line-height: 1.4; color: #333; text-wrap: balance; }
.phone { position: absolute; left: 50%; top: 292px; width: 324px; aspect-ratio: 1000 / 2041; translate: -50% 0; filter: drop-shadow(0 30px 40px rgba(0, 0, 0, 0.3)); }
.phone img { position: absolute; }
.shot { left: 5.1%; top: 2.2%; width: 89.8%; height: 95.6%; object-fit: cover; border-radius: 14% / 6.45%; }
.bezel { inset: 0; width: 100%; height: 100%; }
.pin { position: absolute; display: flex; flex-direction: column; align-items: center; gap: 6px; width: 170px; }
.pin img { object-fit: cover; border-radius: 26%; border: 4px solid #fff; box-shadow: 0 2px 4px rgba(0, 0, 0, 0.08), 0 24px 40px -14px rgba(0, 0, 0, 0.4); }
.pin b { font-size: 14px; font-weight: 700; color: #1c1c1e; }
.pin span { margin-top: -5px; font-size: 13px; color: #6e6e73; }`,
    `<main><h1>${hero.headline}</h1><p>${escapeHTML(hero.lede.split(". ")[0] ?? "")}.</p></main>
<div class="phone"><img class="shot" src="/__assets/screens/discover.png" alt=""><img class="bezel" src="/__assets/apple/iphone-black.webp" alt=""></div>
${heroPins.map((pin) => `<figure class="pin" style="${pin.at}; transform: rotate(${pin.turn}deg)"><img src="/__assets/spots/${pin.file}" width="${pin.size}" height="${pin.size}" alt=""><b>${pin.name}</b><span>${pin.city}</span></figure>`).join("\n")}`,
  );

// The cover's tile with its border and soft shadow. Its inside is the base's white or, for the frame, a transparent
// hole: every shadow is painted outside the box only, and the last one is the white page around it.
const tile = (inside: string) => {
  const { left, top, border, cover } = spotCardTile;
  const radius = spotCardTile.size * spotCardTile.radius - border;
  return `.tile { position: absolute; left: ${left + border}px; top: ${top + border}px; width: ${cover.size}px; height: ${cover.size}px; border-radius: ${radius}px; background: ${inside};
  box-shadow: 0 0 0 ${border}px #fff, 0 4px 8px ${border}px rgba(0, 0, 0, 0.08), 0 50px 80px ${border - 24}px rgba(0, 0, 0, 0.45), 0 0 0 ${size.width}px #fff; }`;
};

const { pill } = spotCardColumn;
// sips crops from the centre when the offset is 0, 0, so the pill is drawn clear of the corner.
const pillAt = { left: spotCardColumn.left, top: spotCardBrand.top };
const spotParts = {
  base: card(`${tile("#fff")}\n.brand { position: absolute; left: ${spotCardBrand.left}px; top: ${spotCardBrand.top}px; }`, `<div class="tile"></div>${brand}`),
  frame: card(tile("transparent"), `<div class="tile"></div>`, "transparent"),
  pill: card(
    `.pill { position: absolute; left: ${pillAt.left}px; top: ${pillAt.top}px; width: ${pill.width}px; height: ${pill.height}px; border-radius: 999px; background: #000; color: #fff; font-size: 24px; font-weight: 600; line-height: ${pill.height}px; text-align: center; }`,
    `<div class="pill">${pill.text}</div>`,
    "transparent",
  ),
  empty: (color: string) =>
    card(
      `.empty { position: absolute; left: ${spotCardTile.cover.left}px; top: ${spotCardTile.cover.top}px; width: ${spotCardTile.cover.size}px; height: ${spotCardTile.cover.size}px; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, ${color} 16%, #fff); }`,
      `<div class="empty"><svg width="64" height="112" viewBox="-33 -33 66 116" aria-hidden="true"><path fill="${color}" fill-rule="evenodd" stroke="${color}" stroke-width="6" stroke-linejoin="round" d="M-27.81 11.25A30 30 0 1 1 27.81 11.25L0 80Z M13 0A13 13 0 1 0 -13 0A13 13 0 1 0 13 0Z"/></svg></div>`,
    ),
};

type Shot = {
  name: string;
  page: () => string;
  scale: number;
  outputs: string[];
  format: { jpeg: number } | "png";
  transparent?: boolean;
  crop?: { left: number; top: number; width: number; height: number };
};

const partOutput = (part: string) => path.join(shareDirectory, "spot-card", path.basename(part));

const shots: Shot[] = [
  // 1.5×, not 2×: WhatsApp drops link previews over ~300 KB.
  { name: "share", page: homeCard, scale: 1.5, format: { jpeg: 80 }, outputs: [path.join(shareDirectory, "home.jpg")] },
  { name: "readme", page: homeCard, scale: 2, format: { jpeg: 82 }, outputs: [path.join(root, "../../.github/assets/hero.jpg"), ...process.argv.slice(2)] },
  ...shareCards.map((share) => ({ name: share.name, page: () => legalCard(share), scale: 1.5, format: { jpeg: 82 }, outputs: [path.join(shareDirectory, `${share.name}.jpg`)] })),
  // The spot card's parts are drawn at the card's own size: Images composes them pixel for pixel.
  { name: "spot-base", page: () => spotParts.base, scale: 1, format: { jpeg: 92 }, outputs: [partOutput(spotCardParts.base)] },
  {
    name: "spot-frame",
    page: () => spotParts.frame,
    scale: 1,
    format: "png",
    transparent: true,
    crop: { left: spotCardTile.left, top: spotCardTile.top, width: spotCardTile.size, height: spotCardTile.size },
    outputs: [partOutput(spotCardParts.frame)],
  },
  {
    name: "spot-pill",
    page: () => spotParts.pill,
    scale: 1,
    format: "png",
    transparent: true,
    crop: { ...pillAt, width: pill.width, height: pill.height },
    outputs: [partOutput(spotCardParts.pill)],
  },
  ...spotKinds.map((kind) => ({
    name: `spot-empty-${kind}`,
    page: () => spotParts.empty(kindColors[kind]),
    scale: 1,
    format: "png" as const,
    crop: { left: spotCardTile.cover.left, top: spotCardTile.cover.top, width: spotCardTile.cover.size, height: spotCardTile.cover.size },
    outputs: [partOutput(spotCardParts.empty(kind))],
  })),
];

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const shot = shots.find((candidate) => pathname === `/__${candidate.name}`);
    if (shot) return new Response(shot.page(), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    const file = Bun.file(path.join(assets, pathname.startsWith("/__assets/") ? pathname.slice("/__assets/".length) : "missing"));
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
  },
});

function run(command: string[]) {
  const result = Bun.spawnSync(command);
  if (result.exitCode !== 0) throw new Error(`${command[0]} failed: ${result.stderr.toString()}`);
}

const directory = await mkdtemp(path.join(tmpdir(), "share-images-"));
try {
  await mkdir(path.join(shareDirectory, "spot-card"), { recursive: true });
  for (const shot of shots) {
    let png = path.join(directory, `${shot.name}.png`);
    // Async: a sync spawn would block the server Chrome is loading the page from.
    const render = Bun.spawn([
      chrome,
      "--headless",
      "--hide-scrollbars",
      `--window-size=${size.width},${size.height}`,
      `--force-device-scale-factor=${shot.scale}`,
      ...(shot.transparent ? ["--default-background-color=00000000"] : []),
      "--virtual-time-budget=5000",
      `--screenshot=${png}`,
      `${server.url}__${shot.name}`,
    ], { stdout: "ignore", stderr: "pipe" });
    if ((await render.exited) !== 0) throw new Error(`Chrome failed: ${await new Response(render.stderr).text()}`);
    if (shot.crop) {
      const { left, top, width, height } = shot.crop;
      const cropped = path.join(directory, `${shot.name}-cropped.png`);
      run(["sips", "--cropToHeightWidth", String(height), String(width), "--cropOffset", String(top), String(left), png, "--out", cropped]);
      png = cropped;
    }
    let output = png;
    if (shot.format !== "png") {
      output = path.join(directory, `${shot.name}.jpg`);
      run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", String(shot.format.jpeg), png, "--out", output]);
    }
    const bytes = await readFile(output);
    for (const destination of shot.outputs) await writeFile(destination, bytes);
    console.log(`${shot.name}: ${Math.round(bytes.length / 1024)} KB → ${shot.outputs.map((file) => path.relative(root, file)).join(", ")}`);
  }
} finally {
  await server.stop();
  await rm(directory, { recursive: true, force: true });
}
