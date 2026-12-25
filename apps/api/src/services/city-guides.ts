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
  const rows = await db
    .select({
      slug: city.slug,
      name: city.name,
      countryCode: city.countryCode,
      id: spot.id,
      title: spot.title,
      kind: spot.kind,
      cover: indexColumns.cover,
      obstacles: spot.obstacles,
      location: spot.location,
    })
    .from(city)
    .innerJoin(spot, and(eq(spot.cityId, city.id), listed))
    .leftJoin(spotPhoto, coverJoin)
    .where(eq(city.slug, slug))
    .orderBy(sql`${spotPhoto.id} is null`, asc(spot.title))
    .limit(MAX_GUIDE_SPOTS);
  // A city made ahead of its first spot stays hidden, as it does in the apps.
  const [first] = rows;
  if (!first) return undefined;
  const { slug: citySlug, name, countryCode } = first;
  return { slug: citySlug, name, countryCode, spots: rows.map(({ slug: _, name: __, countryCode: ___, ...row }) => toIndexRow(row)) };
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
