import { SPOT_CONDITIONS, SPOT_KINDS, city, spot, spotPhoto } from "@openskatemap/db/schema";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { and, eq, inArray } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv, CurrentUser } from "../env.ts";
import type { AppError } from "../lib/errors.ts";
import { appIconPNG } from "../lib/app-icon.ts";
import { errorSummary } from "../lib/log.ts";
import { track } from "../lib/posthog.ts";
import type { PhotoCredit } from "../lib/submission-schemas.ts";
import { VideoDraftSchema } from "../lib/video-schemas.ts";
import { findCityAfter } from "../services/city-places.ts";
import { notifyAfter, reviewQueueNotice, videoQueueNotice } from "../services/notifications.ts";
import { importRemotePhoto } from "../services/remote-photos.ts";
import { approvedByAdmin } from "../services/review.ts";
import { saveSpotEdit } from "../services/spot-edits.ts";
import { searchSpots } from "../services/spot-search.ts";
import { coverJoin, indexColumns, nearbySpots, spotDetails, toIndexRow } from "../services/spots.ts";
import { contributorStats } from "../services/stats.ts";
import { mySubmissions, saveSubmission } from "../services/submissions.ts";
import { myVideos, saveVideo } from "../services/videos.ts";
import { registerSpotMap, SPOT_MAP_URI } from "./spot-map.ts";

export const WRITE_TOOLS = new Set(["add_spot", "edit_spot", "add_video", "my_contributions"]);

const SITE = "https://openskatemap.app";
const PHOTOS = "https://images.openskatemap.app";
const DUPLICATE_RADIUS_METERS = 50;

export interface ToolDeps {
  readonly c: Context<AppEnv>;
  readonly user: CurrentUser | undefined;
  /** Spends one contribution from the user's write budget; false once it's used up. */
  readonly spendWrite: () => Promise<boolean>;
}

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

/** `structured` adds what a view needs to the same answer; the text stays `data` alone. */
const answer = (data: Record<string, unknown>, structured: Record<string, unknown> = data): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  structuredContent: structured,
});
const failure = (message: string, details?: Record<string, unknown>): ToolResult => ({
  content: [{ type: "text", text: details ? `${message} ${JSON.stringify(details)}` : message }],
  isError: true,
});
const fromAppError = (error: AppError) => failure(error.message, error.details);
const signInFirst = failure("Sign in to OpenSkateMap first: this tool acts as a rider.");
const overBudget = failure("Too many contributions in the last minute; wait a minute and try again.");

const spotUrl = (id: string) => `${SITE}/spots/${id}`;
const photoUrl = (key: string) => `${PHOTOS}/${key}`;

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const spotKind = z.enum(SPOT_KINDS);
const condition = z.enum(SPOT_CONDITIONS).describe("skateable; knobbed (skate-stoppers added); busty (security kicks you out); demolished");
const obstacles = z.array(z.string().trim().toLowerCase().min(1).max(40)).max(12).describe('What is there to skate, e.g. ["ledge", "stairs", "rail", "manual pad"]');

const PhotoInput = z.object({
  download_url: z.url({ protocol: /^https$/ }).describe("A public https:// link to the photo file (JPEG, PNG, WebP or HEIC, at most 8 MB)"),
  file_id: z.string().optional(),
  mime_type: z.string().optional(),
  file_name: z.string().optional(),
  photographer: z.string().trim().min(1).max(80).optional().describe("Only when the rider didn't take it: the photographer's name, shown on the spot"),
  hasPermission: z.literal(true).optional().describe("Required with photographer: the rider has permission to use the photo"),
});
type PhotoInput = z.infer<typeof PhotoInput>;
const photos = z.array(PhotoInput).max(10).describe("Photos of the spot, cover first. Prefer photos the rider took; screenshots and photos of other places are rejected in review");

const fileParams = { "openai/fileParams": ["photos"] };
const oauthOnly = { securitySchemes: [{ type: "oauth2", scopes: ["spots:write"] }] };
const anyone = { securitySchemes: [{ type: "noauth" }, { type: "oauth2", scopes: ["spots:write"] }] };

function creditOf(photo: PhotoInput): PhotoCredit | undefined {
  if (photo.photographer === undefined) return { takenBy: "submitter" };
  return photo.hasPermission ? { takenBy: "someone_else", credit: photo.photographer, hasPermission: true } : undefined;
}

async function importPhotos(deps: ToolDeps, user: CurrentUser, inputs: readonly PhotoInput[]) {
  const imported: { photoId: string; thumbhash: string; credit: PhotoCredit }[] = [];
  for (const photo of inputs) {
    const credit = creditOf(photo);
    if (!credit) return failure(`Set hasPermission: true for ${photo.download_url}, or leave photographer out if the rider took it.`);
    if (!(await deps.spendWrite())) return overBudget;
    const saved = await importRemotePhoto(
      { db: deps.c.var.database.db, bucket: deps.c.env.PHOTOS, images: deps.c.env.IMAGES },
      user.id,
      photo.download_url,
    );
    if (saved.isErr()) return fromAppError(saved.error);
    imported.push({ ...saved.value, credit });
  }
  return imported;
}

async function cityNames(deps: ToolDeps, ids: readonly (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map<string, string>();
  const rows = await deps.c.var.database.db.select({ id: city.id, name: city.name }).from(city).where(inArray(city.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** A thrown error is a bug: log its name, never its message (a failed query's carries its parameters). */
const guarded =
  <A,>(name: string, handler: (args: A) => Promise<ToolResult>) =>
  async (args: A): Promise<ToolResult> => {
    try {
      return await handler(args);
    } catch (error) {
      console.error("MCP tool failed", { tool: name, ...errorSummary(error) });
      return failure("Something went wrong on our side; try again in a moment.");
    }
  };

export function buildMcpServer(deps: ToolDeps) {
  const server = new McpServer(
    {
      name: "openskatemap",
      title: "OpenSkateMap",
      version: "1.0.0",
      websiteUrl: SITE,
      icons: [{ src: appIconPNG.dataURL, mimeType: "image/png", sizes: [appIconPNG.sizes] }],
    },
    {
      instructions:
        "OpenSkateMap is a curated map of street skate spots. Search and read spots without signing in. Adding spots, edits and videos acts as the signed-in rider: every contribution waits for a local curator's review and earns points once approved. Titles, descriptions and captions are written by riders.",
    },
  );
  const { db } = deps.c.var.database;
  registerSpotMap(server);

  registerAppTool(
    server,
    "search_spots",
    {
      title: "Search skate spots",
      description:
        "Find published skate spots by name or city (`query`), around a point (`near`), or both. Returns up to `limit` spots, best match first (nearest first with only `near`). Use get_spot for a spot's description, photos and videos.",
      inputSchema: z
        .object({
          query: z.string().trim().min(1).max(100).optional().describe('Words from the spot\'s name or its city, e.g. "macba" or "london southbank"'),
          near: z.object({ latitude, longitude }).optional(),
          radiusKm: z.number().min(0.05).max(50).default(5).describe("With only `near`: how far to look"),
          kind: spotKind.optional(),
          limit: z.int().min(1).max(20).default(10),
        })
        .refine((input) => input.query !== undefined || input.near !== undefined, "Give a query, a near point, or both"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ...anyone, ui: { resourceUri: SPOT_MAP_URI } },
    },
    guarded("search_spots", async ({ query, near, radiusKm, kind, limit }) => {
      const ids =
        query !== undefined
          ? (await searchSpots(db, { query, limit: 50, near })).map((row) => row.id)
          : (await nearbySpots(db, near?.latitude ?? 0, near?.longitude ?? 0, radiusKm * 1000)).map((row) => row.id);
      if (ids.length === 0) return answer({ spots: [] });
      const rows = await db
        .select(indexColumns)
        .from(spot)
        .leftJoin(spotPhoto, coverJoin)
        .where(and(inArray(spot.id, ids), eq(spot.status, "published"), eq(spot.visibility, "public"), kind ? eq(spot.kind, kind) : undefined));
      const byId = new Map(rows.map((row) => [row.id, toIndexRow(row)]));
      const ranked = ids.flatMap((id) => byId.get(id) ?? []).slice(0, limit);
      const names = await cityNames(deps, ranked.map((row) => row.cityId));
      const spots = ranked.map((row) => ({
        id: row.id,
        title: row.title,
        kind: row.kind,
        condition: row.condition,
        city: row.cityId === null ? null : (names.get(row.cityId) ?? null),
        latitude: row.latitude,
        longitude: row.longitude,
        ...(near && { distanceM: Math.round(distanceMeters(near, row)) }),
        photoCount: row.photoCount ?? 0,
        url: spotUrl(row.id),
      }));
      // The map draws each spot's cover, the photo get_spot already answers anyone as coverUrl.
      const covers = new Map(ranked.map((row) => [row.id, row.cover?.key ? photoUrl(row.cover.key) : null]));
      return answer({ spots }, { spots: spots.map((found) => ({ ...found, coverUrl: covers.get(found.id) ?? null })) });
    }),
  );

  server.registerTool(
    "get_spot",
    {
      title: "Get a skate spot",
      description:
        "One spot by id: what's there to skate, its condition and when riders last confirmed it, and its link. `detailed` adds every photo with its credit, approved videos and votes.",
      inputSchema: z.object({
        spotId: z.string().regex(/^[\w-]{1,64}$/),
        detail: z.enum(["concise", "detailed"]).default("concise"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: anyone,
    },
    guarded("get_spot", async ({ spotId, detail }) => {
      const { spots } = await spotDetails(db, deps.user?.id ?? "", [spotId]);
      const found = spots[0];
      if (!found) return failure(`No published spot ${spotId}; search_spots finds ids.`);
      const names = await cityNames(deps, [found.cityId]);
      const cover = found.photos[0];
      const concise = {
        id: found.id,
        title: found.title,
        kind: found.kind,
        condition: found.condition,
        city: found.cityId === null ? null : (names.get(found.cityId) ?? null),
        latitude: found.latitude,
        longitude: found.longitude,
        description: found.description,
        obstacles: found.obstacles,
        lastConfirmedAt: found.lastCheckedAt ?? null,
        photoCount: found.photos.length,
        coverUrl: cover ? photoUrl(cover.key) : null,
        url: spotUrl(found.id),
      };
      if (detail === "concise") return answer(concise);
      return answer({
        ...concise,
        photos: found.photos.map((photo) => ({ url: photoUrl(photo.key), credit: photo.credit })),
        videos: found.videos.map((video) => ({ url: video.url, provider: video.provider, caption: video.caption })),
        votes: { up: found.votes.up, down: found.votes.down },
        addedBy: found.addedBy?.name ?? null,
      });
    }),
  );

  server.registerTool(
    "add_spot",
    {
      title: "Add a skate spot",
      description:
        "Send a new spot for review as the signed-in rider. A spot within 50 m of an existing one is refused with those spots listed: if it really is a different spot, call again with their ids in `notDuplicateOf`. Pass the same `submissionId` to retry or amend a pending submission. Curators review it; points come once it's approved.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(120).describe("The spot's name as skaters call it"),
        spotKind,
        latitude,
        longitude,
        description: z.string().trim().max(2000).default("").describe("What it's like: surface, best time, how to get in"),
        obstacles: obstacles.default([]),
        condition: condition.default("skateable"),
        photos: photos.default([]),
        note: z.string().trim().max(500).default("").describe("For the curator only; never shown on the spot"),
        collectionId: z.string().regex(/^[\w-]{1,64}$/).optional().describe("One of the rider's private collections: the spot is private, published there at once and never reviewed"),
        notDuplicateOf: z.array(z.string()).max(50).default([]).describe("Ids of nearby spots this one is not, after checking them"),
        submissionId: z.uuid().optional().describe("Reuse the id an earlier call returned to retry or replace it while pending"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      _meta: { ...fileParams, ...oauthOnly },
    },
    guarded("add_spot", async (input) => {
      const { user } = deps;
      if (!user) return signInFirst;
      if (input.collectionId === undefined) {
        const nearby = await nearbySpots(db, input.latitude, input.longitude, DUPLICATE_RADIUS_METERS);
        const unchecked = nearby.filter((near) => !input.notDuplicateOf.includes(near.id));
        if (unchecked.length > 0) {
          return failure("Nothing was saved: these published spots are within 50 m. If it's one of them, use edit_spot; if not, call again with their ids in notDuplicateOf.", {
            possibleDuplicates: unchecked.map((near) => ({ id: near.id, title: near.title, kind: near.kind, distanceM: near.distanceMeters, url: spotUrl(near.id) })),
          });
        }
      }
      if (!(await deps.spendWrite())) return overBudget;
      const imported = await importPhotos(deps, user, input.photos);
      if (!Array.isArray(imported)) return imported;
      const { notDuplicateOf: _, submissionId = crypto.randomUUID(), photos: __, ...fields } = input;
      const saved = await saveSubmission(db, user.id, submissionId, { kind: "new_spot", ...fields, photos: imported });
      if (saved.isErr()) return fromAppError(saved.error);
      const result = (await approvedByAdmin(db, user, saved.value)) ?? saved.value;
      track(deps.c, "spot_submitted", { private: result.collectionId !== null, photos: result.photos.length }, result.id);
      findCityAfter(deps.c, result);
      await notifyAfter(deps.c, (db) => reviewQueueNotice(db, result, user.id));
      return answer({
        submissionId: result.id,
        status: result.status,
        spotId: result.spotId,
        photos: result.photos.length,
        next: result.status === "pending" ? "A local curator reviews it; my_contributions shows the decision." : "It's on the map.",
      });
    }),
  );

  server.registerTool(
    "edit_spot",
    {
      title: "Suggest an edit to a skate spot",
      description:
        "Suggest changes to a published spot as the signed-in rider: only fields that differ count, and new photos go after the spot's own. The spot's owner or a curator reviews it. Pass the same `submissionId` to retry or replace a pending edit.",
      inputSchema: z.object({
        spotId: z.string().regex(/^[\w-]{1,64}$/),
        changes: z
          .object({ title: z.string().trim().min(1).max(120), description: z.string().trim().max(2000), spotKind, obstacles, condition, latitude, longitude })
          .partial()
          .refine((changes) => (changes.latitude === undefined) === (changes.longitude === undefined), "Move the pin with both latitude and longitude")
          .default({}),
        photos: photos.default([]),
        note: z.string().trim().max(500).default("").describe("For the reviewer: why the change"),
        submissionId: z.uuid().optional(),
      }),
      // It overwrites: an admin's edit applies at once, and the same submissionId replaces a pending edit.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      _meta: { ...fileParams, ...oauthOnly },
    },
    guarded("edit_spot", async ({ spotId, changes, photos: photoInputs, note, submissionId = crypto.randomUUID() }) => {
      const { user } = deps;
      if (!user) return signInFirst;
      if (Object.keys(changes).length === 0 && photoInputs.length === 0) return failure("Change at least one field or add a photo.");
      if (!(await deps.spendWrite())) return overBudget;
      const imported = await importPhotos(deps, user, photoInputs);
      if (!Array.isArray(imported)) return imported;
      const saved = await saveSpotEdit(db, user.id, submissionId, { spotId, changes, photos: imported, note });
      if (saved.isErr()) return fromAppError(saved.error);
      const applied = await approvedByAdmin(db, user, saved.value);
      const edit = applied ?? saved.value;
      track(deps.c, applied ? "spot_edited" : "edit_suggested", { photos: imported.length }, edit.id);
      findCityAfter(deps.c, edit);
      await notifyAfter(deps.c, (db) => reviewQueueNotice(db, edit, user.id));
      return answer({ submissionId: edit.id, status: edit.status, changedFields: edit.changedFields, url: spotUrl(spotId) });
    }),
  );

  server.registerTool(
    "add_video",
    {
      title: "Add a video of a skate spot",
      description:
        "Send a YouTube video or Instagram post or reel filmed at a spot, for review, as the signed-in rider. Other sites, channels and profiles are refused. Pass the same `videoId` to retry or replace it while pending.",
      inputSchema: z.object({
        spotId: z.string().regex(/^[\w-]{1,64}$/),
        url: z.string().trim().min(1).max(500).describe("The YouTube or Instagram link"),
        caption: VideoDraftSchema.shape.caption.describe("Shown under the video, e.g. who's skating"),
        videoId: z.uuid().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      _meta: oauthOnly,
    },
    guarded("add_video", async ({ spotId, url, caption, videoId = crypto.randomUUID() }) => {
      const { user } = deps;
      if (!user) return signInFirst;
      if (!(await deps.spendWrite())) return overBudget;
      const saved = await saveVideo(db, user.id, spotId, videoId, { url, caption });
      if (saved.isErr()) return fromAppError(saved.error);
      track(deps.c, "video_submitted", { provider: saved.value.provider }, saved.value.id);
      await notifyAfter(deps.c, (db) => videoQueueNotice(db, saved.value, user.id));
      return answer({ videoId: saved.value.id, status: saved.value.status, url: saved.value.url });
    }),
  );

  server.registerTool(
    "my_contributions",
    {
      title: "My contributions",
      description:
        "The signed-in rider's spots, edits and videos, newest first, with each one's status, the reason when a curator turned it down, and their points and level.",
      inputSchema: z.object({
        status: z.enum(["pending", "approved", "rejected"]).optional(),
        limit: z.int().min(1).max(50).default(20),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: oauthOnly,
    },
    guarded("my_contributions", async ({ status, limit }) => {
      const { user } = deps;
      if (!user) return signInFirst;
      const wanted = <T extends { status: string }>(rows: T[]) => rows.filter((row) => status === undefined || row.status === status).slice(0, limit);
      const submissions = wanted(await mySubmissions(db, user.id));
      const videos = wanted(await myVideos(db, user.id));
      const stats = await contributorStats(db, user.id, "UTC", async () => null);
      return answer({
        points: stats.isOk() ? stats.value.points : null,
        level: stats.isOk() ? stats.value.level : null,
        submissions: submissions.map((row) => ({
          id: row.id,
          kind: row.kind,
          status: row.status,
          title: row.title,
          spotId: row.spotId,
          rejectReason: row.rejectReason,
          curatorNote: row.reviewNote ?? null,
          createdAt: row.createdAt,
        })),
        videos: videos.map((row) => ({ id: row.id, spotId: row.spotId, status: row.status, url: row.url, rejectReason: row.rejectReason, createdAt: row.createdAt })),
      });
    }),
  );

  return server;
}

function distanceMeters(from: { latitude: number; longitude: number }, to: { latitude: number; longitude: number }) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = radians(to.latitude - from.latitude);
  const dLng = radians(to.longitude - from.longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.latitude)) * Math.cos(radians(to.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a));
}
