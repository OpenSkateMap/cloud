import type { Database } from "@openskatemap/db";
import { clipUpload, collection, photoUpload, profile, spot, spotPhoto, spotVideo, submission, user } from "@openskatemap/db/schema";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { AppleTokenSettings } from "../lib/auth-settings.ts";
import { parsePushSettings, removePushSubscriber } from "../lib/buzzkit.ts";
import { logFailure } from "../lib/log.ts";
import { deletePerson, parsePersonsSettings } from "../lib/posthog.ts";
import { revokeAppleToken } from "./apple-tokens.ts";
import { isUnusedClip } from "./clips.ts";
import { isUnusedUpload, R2_DELETE_LIMIT } from "./photos.ts";

// App Review requires revoking Sign in with Apple tokens when an account is deleted.
/** `stillWanted` runs first inside the deletion's transaction: false leaves the account as it is (and returns false). */
export async function deleteAccount(
  db: Database,
  bucket: Pick<R2Bucket, "delete">,
  userId: string,
  { apple, stillWanted }: { apple?: AppleTokenSettings | undefined; stillWanted?: (tx: Database) => Promise<boolean> } = {},
): Promise<boolean> {
  if (apple) {
    const revoked = await revokeAppleToken(db, apple, userId);
    if (revoked.isErr()) console.error("Apple token revocation failed", { reason: revoked.error });
  }
  const unusedKeys = await db.transaction(async (tx) => {
    if (stillWanted && !(await stillWanted(tx))) return undefined;
    await lockWhatChanges(tx, userId);
    // The account's collections and profile go first, so their photos count as unused (they'd go with it anyway).
    await tx.delete(collection).where(eq(collection.ownerId, userId));
    await tx.delete(profile).where(eq(profile.userId, userId));
    const unused = await tx
      .select({ id: photoUpload.id, r2Key: photoUpload.r2Key })
      .from(photoUpload)
      .where(and(eq(photoUpload.uploadedBy, userId), isUnusedUpload));
    if (unused.length > 0) await tx.delete(photoUpload).where(inArray(photoUpload.id, unused.map((photo) => photo.id)));
    const unusedClips = await tx
      .select({ id: clipUpload.id, r2Key: clipUpload.r2Key })
      .from(clipUpload)
      .where(and(eq(clipUpload.uploadedBy, userId), isUnusedClip));
    if (unusedClips.length > 0) await tx.delete(clipUpload).where(inArray(clipUpload.id, unusedClips.map((clip) => clip.id)));
    await tx.delete(user).where(eq(user.id, userId));
    return [...unused, ...unusedClips].map((upload) => upload.r2Key);
  });
  if (unusedKeys === undefined) return false;
  for (let start = 0; start < unusedKeys.length; start += R2_DELETE_LIMIT) {
    try {
      await bucket.delete(unusedKeys.slice(start, start + R2_DELETE_LIMIT));
    } catch (error) {
      logFailure("Deleting a deleted account's unused uploads failed", error);
    }
  }
  return true;
}

/**
 * Locks the reviewed rows and spots that deleting the user changes, before the first change takes the version lock
 * (migration 0003): a review locks its submission or video, then the spot, then that lock, and in any other order the
 * two could wait for each other.
 */
async function lockWhatChanges(tx: Database, userId: string) {
  await tx.select({ id: submission.id }).from(submission).where(or(eq(submission.submittedBy, userId), eq(submission.reviewedBy, userId))).orderBy(asc(submission.id)).for("no key update");
  await tx.select({ id: spotVideo.id }).from(spotVideo).where(or(eq(spotVideo.submittedBy, userId), eq(spotVideo.reviewedBy, userId))).orderBy(asc(spotVideo.id)).for("no key update");
  await tx
    .select({ id: spot.id })
    .from(spot)
    .where(
      or(
        eq(spot.createdBy, userId),
        eq(spot.approvedBy, userId),
        inArray(spot.id, tx.select({ id: spotPhoto.spotId }).from(spotPhoto).where(eq(spotPhoto.uploadedBy, userId))),
      ),
    )
    .orderBy(asc(spot.id))
    .for("no key update");
}

/** The rest of an account's erasure, outside our database: its push subscriber and its analytics person. */
export function eraseElsewhere(env: Env, userId: string): Promise<void>[] {
  const push = parsePushSettings(env);
  const persons = parsePersonsSettings(env);
  return [...(push ? [removePushSubscriber(push, userId)] : []), ...(persons ? [deletePerson(persons, userId)] : [])];
}
