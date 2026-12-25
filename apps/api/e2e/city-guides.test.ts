import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Database, openDatabase, schema } from "@openskatemap/db";
import { eq, sql } from "drizzle-orm";
import { CityGuideSchema, type CityGuideSummary, type SpotPin } from "../src/lib/spot-schemas.ts";
import { call, createRider, e2eUrl } from "./support.ts";

const { city, spot, spotPhoto, user } = schema;

describe.skipIf(!e2eUrl)("city guides (database)", () => {
  const database = e2eUrl ? openDatabase(e2eUrl) : undefined;
  const tag = crypto.randomUUID().slice(0, 8);
  const slug = `e2e-guide-${tag}`;
  const emptySlug = `e2e-guide-empty-${tag}`;
  const id = (name: string) => `e2e-guide-${tag}-${name}`;
  const inside = { latitude: 51.5065, longitude: -0.1167 };
  let db: Database;
  let rider: Awaited<ReturnType<typeof createRider>>;

  beforeAll(async () => {
    db = (await database!).db;
    rider = await createRider(db, "Guide Local");
    await db.insert(city).values([
      { id: id("city"), slug, name: `Guide City ${tag}`, countryCode: "GB", area: sql`ST_Multi(ST_MakeEnvelope(-0.125, 51.50, -0.105, 51.51, 4326))` },
      { id: id("empty"), slug: emptySlug, name: `Empty City ${tag}`, countryCode: "GB", area: sql`ST_Multi(ST_MakeEnvelope(10.0, 10.0, 10.1, 10.1, 4326))` },
    ]);
    await db.insert(spot).values([
      { id: id("covered"), title: "Undercroft", description: "Ask the locals before filming.", kind: "plaza", obstacles: ["ledges", "banks"], location: inside, createdBy: rider.userId },
      { id: id("bare"), title: "A Bench", kind: "street", obstacles: ["benches"], location: inside },
      { id: id("private"), title: "Secret DIY", kind: "diy", location: inside, visibility: "private", createdBy: rider.userId },
      { id: id("removed"), title: "Gone Ledge", kind: "street", location: inside, status: "removed" },
    ]);
    await db.insert(spotPhoto).values({ id: id("cover"), spotId: id("covered"), r2Key: `photos/${tag}-0.jpg`, width: 1600, height: 1200, thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI", credit: "@local", uploadedBy: rider.userId, hasPermission: true, position: 0 });
  });

  afterAll(async () => {
    await db.delete(spot).where(sql`${spot.id} like ${`e2e-guide-${tag}-%`}`);
    await db.delete(city).where(sql`${city.id} like ${`e2e-guide-${tag}-%`}`);
    await db.delete(user).where(eq(user.id, rider.userId));
    await (await database!).close();
  });

  test("anyone gets a city's published public spots without signing in: name, kind, cover, point and obstacles, nothing else", async () => {
    const { status, headers, body } = await call(`/v1/city-guides/${slug}`);
    expect(status).toBe(200);
    expect(headers.get("cache-control")).toBe("public, max-age=300");
    expect(body.data).toEqual({
      slug,
      name: `Guide City ${tag}`,
      countryCode: "GB",
      spots: [
        { id: id("covered"), title: "Undercroft", kind: "plaza", cover: { key: `photos/${tag}-0.jpg`, width: 1600, height: 1200, thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI" }, obstacles: ["ledges", "banks"], ...inside },
        { id: id("bare"), title: "A Bench", kind: "street", cover: null, obstacles: ["benches"], ...inside },
      ],
    });
    expect(CityGuideSchema.parse(body.data)).toEqual(body.data as never);
    const text = JSON.stringify(body);
    for (const leak of ["Ask the locals", "@local", "Guide Local", "Secret DIY", "Gone Ledge", rider.userId]) {
      expect(text).not.toContain(leak);
    }
  });

  test("the map's pins are every published public spot's name, kind, cover and point, never a private or removed one", async () => {
    const { status, body } = await call("/v1/spot-pins");
    expect(status).toBe(200);
    const pins = (body.data?.pins ?? []) as SpotPin[];
    expect(pins.find((pin) => pin.id === id("bare"))).toEqual({ id: id("bare"), title: "A Bench", kind: "street", cover: null, ...inside });
    expect(pins.some((pin) => pin.id === id("private") || pin.id === id("removed"))).toBe(false);
    const text = JSON.stringify(body);
    for (const leak of ["Ask the locals", "@local", "Guide Local", "benches"]) expect(text).not.toContain(leak);
  });

  test("a big city's page and the map leave no spot out", async () => {
    const [first, ...rest] = Array.from({ length: 5001 }, (_, index) => ({ id: id(`many-${index}`), title: "One of many", kind: "street" as const, location: inside }));
    for (let start = 0; start < rest.length; start += 1000) await db.insert(spot).values(rest.slice(start, start + 1000));
    await db.insert(spot).values(first!);
    const { body: guide } = await call(`/v1/city-guides/${slug}`);
    const { body: map } = await call("/v1/spot-pins");
    await db.delete(spot).where(sql`${spot.id} like ${id("many-%")}`);
    const ofMany = (list: unknown) => (list as { id: string }[]).filter((entry) => entry.id.startsWith(id("many-"))).length;
    expect([ofMany(guide.data?.spots), ofMany(map.data?.pins)]).toEqual([5001, 5001]);
  });

  test("the index lists cities with public spots and how many, never one without", async () => {
    const { status, body } = await call("/v1/city-guides");
    expect(status).toBe(200);
    const cities = (body.data?.cities ?? []) as CityGuideSummary[];
    expect(cities.find((entry) => entry.slug === slug)).toEqual({ slug, name: `Guide City ${tag}`, countryCode: "GB", spotCount: 2 });
    expect(cities.some((entry) => entry.slug === emptySlug)).toBe(false);
  });

  test("a city without public spots and an unknown slug are not found", async () => {
    for (const missing of [emptySlug, `nope-${tag}`]) {
      const { status, body } = await call(`/v1/city-guides/${missing}`);
      expect(status).toBe(404);
      expect(body.error?.code).toBe("not_found");
    }
  });
});
