-- A photo change is a spot change (migration 0003). Touch each spot once per statement instead of once per photo:
-- every touch holds the version lock, so one statement over many photos kept all other spot writes waiting.
DROP TRIGGER "spot_photo_touch_spot" ON "spot_photo";--> statement-breakpoint
CREATE OR REPLACE FUNCTION "spot_photo_touch_spot"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE spot SET updated_at = now() WHERE id IN (SELECT spot_id FROM changed);
  RETURN NULL;
END
$$;--> statement-breakpoint
-- A trigger that reads the changed rows takes one event only.
CREATE TRIGGER "spot_photo_insert_touch_spot" AFTER INSERT ON "spot_photo"
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "spot_photo_touch_spot"();--> statement-breakpoint
CREATE TRIGGER "spot_photo_update_touch_spot" AFTER UPDATE ON "spot_photo"
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "spot_photo_touch_spot"();--> statement-breakpoint
CREATE TRIGGER "spot_photo_delete_touch_spot" AFTER DELETE ON "spot_photo"
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "spot_photo_touch_spot"();
