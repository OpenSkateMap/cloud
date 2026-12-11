import type { Database } from "@openskatemap/db";
import { city, spot, spotPhoto } from "@openskatemap/db/schema";
import { and, asc, count, eq, sql } from "drizzle-orm";
import type { CityGuide, CityGuideSummary, SpotPin } from "../lib/spot-schemas.ts";
import { coverJoin, indexColumns, toIndexRow } from "./spots.ts";

const MAX_GUIDE_SPOTS = 500;
const MAX_PINS = 5000;

const listed = and(eq(spot.status, "published"), eq(spot.visibility, "public"));

export function cityGuideSummaries(db: Database): Promise<CityGuideSummary[]> {
  return db
    .select({ slug: city.slug, name: city.name, countryCode: city.countryCode, spotCount: count(spot.id) })
    .from(city)
    .innerJoin(spot, and(eq(spot.cityId, city.id), listed))
    .groupBy(city.id)
    .orderBy(asc(city.name));
}

export async function cityGuide(db: Database, slug: string): Promise<CityGuide | undefined> {
  const [found] = await db.select({ id: city.id, slug: city.slug, name: city.name, countryCode: city.countryCode }).from(city).where(eq(city.slug, slug));
  if (!found) return undefined;
  const spots = await db
    .select({ id: spot.id, title: spot.title, kind: spot.kind, cover: indexColumns.cover, obstacles: spot.obstacles, location: spot.location })
    .from(spot)
    .leftJoin(spotPhoto, coverJoin)
    .where(and(eq(spot.cityId, found.id), listed))
    .orderBy(sql`${spotPhoto.id} is null`, asc(spot.title))
    .limit(MAX_GUIDE_SPOTS);
  // A city made ahead of its first spot stays hidden, as it does in the apps.
  if (spots.length === 0) return undefined;
  const { id: _, ...place } = found;
  return { ...place, spots: spots.map(toIndexRow) };
}

/** Every published public spot as a map pin: what the apps' map shows anyone, nothing more. */
export async function spotPins(db: Database): Promise<SpotPin[]> {
  const rows = await db
    .select({ id: spot.id, title: spot.title, kind: spot.kind, cover: indexColumns.cover, location: spot.location })
    .from(spot)
    .leftJoin(spotPhoto, coverJoin)
    .where(listed)
    .orderBy(asc(spot.id))
    .limit(MAX_PINS);
  return rows.map(toIndexRow);
}
