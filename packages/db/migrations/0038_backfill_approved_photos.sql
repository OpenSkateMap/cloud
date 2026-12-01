-- Approvals before 0037 recorded neither; their uploads still on the spot are the best record left.
UPDATE "submission" AS s SET "approved_photo_count" = (
  SELECT count(*) FROM "submission_photo" AS sp
  JOIN "photo_upload" AS u ON u."id" = sp."photo_id"
  JOIN "spot_photo" AS f ON f."spot_id" = s."spot_id" AND f."r2_key" = u."r2_key"
  WHERE sp."submission_id" = s."id"
)
WHERE s."status" = 'approved';--> statement-breakpoint
-- A new spot's photos are its first; for an earlier edit nobody can tell any more.
UPDATE "submission" SET "first_photos" = true WHERE "status" = 'approved' AND "kind" = 'new_spot' AND "approved_photo_count" > 0;
