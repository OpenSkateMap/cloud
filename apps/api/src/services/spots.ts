import type { Database } from "@openskatemap/db";
import { city, clipUpload, spot, spotPhoto, submission, user } from "@openskatemap/db/schema";
import { and, asc, eq, exists, gt, inArray, max, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { City, NearbySpot, SpotCard, SpotDetails, SyncPage } from "../lib/spot-schemas.ts";
import { canSeeSpot } from "./collections.ts";
import { approvedVideos } from "./videos.ts";
import { voteTotals } from "./votes.ts";
import { hasBlocked } from "./people.ts";
import { checkSummaries } from "./spot-checks.ts";

export const indexColumns = {
  id: spot.id,
  title: spot.title,
  kind: spot.kind,
  condition: spot.condition,
  cityId: spot.cityId,
  location: spot.location,
  version: spot.version,
  cover: { key: spotPhoto.r2Key, width: spotPhoto.width, height: spotPhoto.height, thumbhash: spotPhoto.thumbhash },
  // Its own alias: the cover join already names spot_photo. Nested, so `spot.id` keeps its table in any select.
  photoCount: sql<number>`(${sql`select count(*) from ${spotPhoto} counted where counted.spot_id = ${spot.id}`})`.mapWith(Number),
  obstacles: spot.obstacles,
};

export const coverJoin = and(eq(spotPhoto.spotId, spot.id), eq(spotPhoto.position, 0));

export const toIndexRow = <Row extends { location: { latitude: number; longitude: number } }>({ location, ...row }: Row) => ({ ...row, ...location });

export async function syncSpots(db: Database, cursor: number, limit: number): Promise<SyncPage> {
  const rows = await db
    .select({ ...indexColumns, status: spot.status })
    .from(spot)
    .leftJoin(spotPhoto, coverJoin)
    // A fresh install (cursor 0) has nothing to delete, so it gets no tombstones.
    .where(and(gt(spot.version, cursor), eq(spot.visibility, "public"), cursor === 0 ? eq(spot.status, "published") : undefined))
    .orderBy(asc(spot.version))
    .limit(limit + 1);

  // Only a cursor nothing is above can be from before the database was reset.
  if (rows.length === 0 && cursor > 0) {
    const [latest] = await db.select({ version: max(spot.version) }).from(spot);
    if (cursor > (latest?.version ?? 0)) return { items: [], tombstones: [], nextCursor: 0, hasMore: false, resetRequired: true };
  }

  const page = rows.slice(0, limit);
  const published = page.filter((row) => row.status === "published");
  return {
    items: published.map(({ status: _, ...row }) => toIndexRow(row)),
    tombstones: page.filter((row) => row.status === "removed").map((row) => row.id),
    nextCursor: page.at(-1)?.version ?? cursor,
    hasMore: rows.length > limit,
    resetRequired: false,
  };
}

const uploader = alias(user, "uploader");

const orZero = (joined: SQLWrapper) => sql<number>`coalesce(${joined}, 0)`.mapWith(Number);

export async function spotDetails(db: Database, viewerId: string, ids: readonly string[]): Promise<SpotDetails> {
  const votes = voteTotals(db, viewerId, ids).as("votes");
  const checks = checkSummaries(db, viewerId, ids).as("checks");
  const rows = await db
    .select({
      id: spot.id,
      title: spot.title,
      description: spot.description,
      kind: spot.kind,
      condition: spot.condition,
      visibility: spot.visibility,
      obstacles: spot.obstacles,
      cityId: spot.cityId,
      location: spot.location,
      version: spot.version,
      createdAt: spot.createdAt,
      addedBy: { id: user.id, name: user.name },
      addedByBlocked: hasBlocked(viewerId, spot.createdBy),
      votes: { up: orZero(votes.up), down: orZero(votes.down), mine: orZero(votes.mine) },
      lastCheckedAt: checks.lastCheckedAt,
      checksLast30Days: orZero(checks.checksLast30Days),
      myLastCheckedAt: checks.myLastCheckedAt,
    })
    .from(spot)
    .leftJoin(user, eq(user.id, spot.createdBy))
    .leftJoin(votes, eq(votes.spotId, spot.id))
    .leftJoin(checks, eq(checks.spotId, spot.id))
    .where(and(inArray(spot.id, [...ids]), eq(spot.status, "published"), canSeeSpot(viewerId)));
  const photos =
    rows.length === 0
      ? []
      : await db
          .select({
            spotId: spotPhoto.spotId,
            id: spotPhoto.id,
            key: spotPhoto.r2Key,
            width: spotPhoto.width,
            height: spotPhoto.height,
            thumbhash: spotPhoto.thumbhash,
            namedCredit: spotPhoto.credit,
            uploaderName: uploader.name,
            uploaderBlocked: hasBlocked(viewerId, spotPhoto.uploadedBy),
            position: spotPhoto.position,
            addedAt: spotPhoto.createdAt,
            clip: { key: clipUpload.r2Key, width: clipUpload.width, height: clipUpload.height, durationMs: clipUpload.durationMs },
          })
          .from(spotPhoto)
          .leftJoin(uploader, eq(uploader.id, spotPhoto.uploadedBy))
          .leftJoin(clipUpload, eq(clipUpload.id, spotPhoto.clipId))
          .where(inArray(spotPhoto.spotId, rows.map((row) => row.id)))
          .orderBy(asc(spotPhoto.position));
  const photosBySpot = Map.groupBy(photos, (photo) => photo.spotId);
  const videosBySpot = await approvedVideos(db, viewerId, rows.map((row) => row.id));
  const found = new Set(rows.map((row) => row.id));
  return {
    spots: rows.map(({ location, createdAt, addedBy, addedByBlocked, lastCheckedAt, myLastCheckedAt, ...row }) => ({
      ...row,
      ...location,
      addedBy: addedByBlocked ? null : addedBy,
      photos: (photosBySpot.get(row.id) ?? []).map(({ spotId: _, namedCredit, uploaderName, uploaderBlocked, addedAt, clip, ...photo }) => ({
        ...photo,
        credit: namedCredit ?? (uploaderBlocked ? null : uploaderName),
        createdAt: addedAt.toISOString(),
        ...(clip === null ? {} : { clip }),
      })),
      videos: videosBySpot.get(row.id) ?? [],
      lastCheckedAt: lastCheckedAt?.toISOString() ?? null,
      myLastCheckedAt: myLastCheckedAt?.toISOString() ?? null,
      createdAt: createdAt.toISOString(),
    })),
    missing: ids.filter((id) => !found.has(id)),
  };
}

function nearbyTo(db: Database, origin: SQL, radiusMeters: number, kind?: NearbySpot["kind"]) {
  // `::geography` on both sides matches the expression index `spot_location_geography_gist`.
  const distance = sql<number>`ST_Distance(${spot.location}::geography, ${origin})`.mapWith(Number);
  return db
    .select({ id: spot.id, title: spot.title, kind: spot.kind, location: spot.location, distance: distance.as("distance") })
    .from(spot)
    .where(and(eq(spot.status, "published"), eq(spot.visibility, "public"), kind && eq(spot.kind, kind), sql`ST_DWithin(${spot.location}::geography, ${origin}, ${radiusMeters})`))
    .orderBy(distance)
    .limit(50);
}

const toNearby = ({ location, distance, ...row }: { id: string; title: string; kind: NearbySpot["kind"]; location: { latitude: number; longitude: number }; distance: number }) => ({
  ...row,
  ...location,
  distanceMeters: Math.round(distance),
});

export async function nearbySpots(db: Database, latitude: number, longitude: number, radiusMeters: number, kind?: NearbySpot["kind"]): Promise<NearbySpot[]> {
  const rows = await nearbyTo(db, sql`ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography`, radiusMeters, kind);
  return rows.map(toNearby);
}

/** `nearbySpots` around each submission's pin, in one query. */
export async function nearbySubmissions(db: Database, submissionIds: readonly string[], radiusMeters: number): Promise<Map<string, NearbySpot[]>> {
  if (submissionIds.length === 0) return new Map();
  const near = nearbyTo(db, sql`${submission.location}::geography`, radiusMeters).as("near");
  const rows = await db
    .select({ submissionId: submission.id, id: near.id, title: near.title, kind: near.kind, location: near.location, distance: near.distance })
    .from(submission)
    .innerJoinLateral(near, sql`true`)
    .where(inArray(submission.id, [...submissionIds]))
    .orderBy(asc(near.distance));
  const bySubmission = new Map<string, NearbySpot[]>();
  for (const { submissionId, ...row } of rows) bySubmission.set(submissionId, [...(bySubmission.get(submissionId) ?? []), toNearby(row)]);
  return bySubmission;
}

const bound = (fn: "ST_XMin" | "ST_XMax" | "ST_YMin" | "ST_YMax") => sql<number>`${sql.raw(fn)}(${city.area})`.mapWith(Number);

export function listCities(db: Database): Promise<City[]> {
  return db
    .select({
      id: city.id,
      slug: city.slug,
      name: city.name,
      names: city.names,
      countryCode: city.countryCode,
      bounds: {
        minLatitude: bound("ST_YMin"),
        minLongitude: bound("ST_XMin"),
        maxLatitude: bound("ST_YMax"),
        maxLongitude: bound("ST_XMax"),
      },
    })
    .from(city)
    // Big cities are made ahead of their first spot; apps see a city once it has one.
    .where(exists(db.select({ one: sql`1` }).from(spot).where(and(eq(spot.cityId, city.id), eq(spot.status, "published"), eq(spot.visibility, "public")))))
    .orderBy(asc(city.name));
}

export async function spotCard(db: Database, id: string): Promise<SpotCard | undefined> {
  const [row] = await db
    .select({
      id: spot.id,
      title: spot.title,
      kind: spot.kind,
      city: city.name,
      citySlug: city.slug,
      version: spot.version,
      cover: indexColumns.cover,
    })
    .from(spot)
    .leftJoin(city, eq(city.id, spot.cityId))
    .leftJoin(spotPhoto, coverJoin)
    .where(and(eq(spot.id, id), eq(spot.status, "published"), eq(spot.visibility, "public")));
  return row;
}

