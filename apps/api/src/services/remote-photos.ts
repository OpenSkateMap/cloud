import type { Database } from "@openskatemap/db";
import { rgbaToThumbHash } from "thumbhash";
import type { AppError } from "../lib/errors.ts";
import { cleanJpeg } from "../lib/jpeg.ts";
import { type Fetch, fetchPublic, type PublicFetchFailure } from "../lib/public-fetch.ts";
import { err, ok, type Result } from "../lib/result.ts";
import { savePhoto, type UploadStore } from "./photos.ts";

export const REMOTE_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
const MAX_SIDE = 4096;
const THUMB_SIDE = 100;

export type PhotoImages = Pick<ImagesBinding, "input">;

export interface ImportedPhoto {
  readonly photoId: string;
  readonly thumbhash: string;
}

const fetchProblem = (url: string, failure: PublicFetchFailure): string => {
  switch (failure.kind) {
    case "not_public":
      return `${url} isn't a public https:// link`;
    case "too_many_redirects":
      return `${url} redirects too many times`;
    case "too_large":
      return `${url} is larger than ${failure.maxBytes / 1024 / 1024} MB`;
    case "status":
      return `${url} answered HTTP ${failure.status}`;
    case "unreachable":
      return `${url} couldn't be reached`;
  }
};

const streamOf = (bytes: Uint8Array) => new Response(bytes).body ?? new ReadableStream<Uint8Array>();

/** Images may round a scaled side either way; raw RGBA carries no header, so its length settles which. */
function thumbSize(width: number, height: number, length: number): { width: number; height: number } | undefined {
  const scale = Math.min(1, THUMB_SIDE / width, THUMB_SIDE / height);
  const options = (side: number) => [...new Set([Math.round(side * scale), Math.floor(side * scale), Math.ceil(side * scale)])].filter((value) => value > 0);
  for (const w of options(width)) for (const h of options(height)) if (w * h * 4 === length) return { width: w, height: h };
  return undefined;
}

/**
 * A photo at a public URL, made into what the app uploads: an upright JPEG (Images applies the orientation and
 * re-encodes), then stored through `savePhoto`, which strips the metadata as it does for every upload.
 */
export async function importRemotePhoto(
  deps: { db: Database; bucket: UploadStore; images: PhotoImages; fetcher?: Fetch },
  uploaderId: string,
  url: string,
): Promise<Result<ImportedPhoto, AppError>> {
  const fetched = await fetchPublic(url, {
    maxBytes: REMOTE_PHOTO_MAX_BYTES,
    timeoutMs: 10_000,
    maxRedirects: 3,
    accept: "image/jpeg,image/png,image/webp,image/heic,image/*;q=0.8",
    ...(deps.fetcher && { fetcher: deps.fetcher }),
  });
  if (fetched.isErr()) return err({ code: "validation_failed", message: fetchProblem(url, fetched.error) });
  if (!fetched.value.contentType.startsWith("image/")) {
    return err({ code: "validation_failed", message: `${url} is ${fetched.value.contentType || "not an image"}, not a photo` });
  }
  let jpeg: Uint8Array;
  let rgba: Uint8Array;
  try {
    const upright = await deps.images
      .input(streamOf(fetched.value.bytes))
      .transform({ width: MAX_SIDE, height: MAX_SIDE, fit: "scale-down" })
      .output({ format: "image/jpeg", quality: 85 });
    jpeg = new Uint8Array(await upright.response().arrayBuffer());
    const thumb = await deps.images
      .input(streamOf(jpeg))
      .transform({ width: THUMB_SIDE, height: THUMB_SIDE, fit: "scale-down" })
      .output({ format: "rgba" });
    rgba = new Uint8Array(await thumb.response().arrayBuffer());
  } catch {
    // Images throws for anything it can't decode; the agent can only try another photo.
    return err({ code: "validation_failed", message: `${url} isn't a photo we can read (JPEG, PNG, WebP or HEIC)` });
  }
  const measured = cleanJpeg(jpeg);
  if (measured.isErr()) return err({ code: "validation_failed", message: `${url} isn't a usable photo: ${measured.error}` });
  const size = thumbSize(measured.value.width, measured.value.height, rgba.length);
  if (!size) return err({ code: "internal_error", message: "The photo's preview couldn't be made" });
  const thumbhash = btoa(String.fromCharCode(...rgbaToThumbHash(size.width, size.height, rgba)));
  const photoId = crypto.randomUUID();
  const saved = await savePhoto(deps.db, deps.bucket, uploaderId, photoId, jpeg);
  if (saved.isErr()) return err(saved.error);
  return ok({ photoId, thumbhash });
}
