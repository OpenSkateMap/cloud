CREATE TABLE "curator_application" (
	"id" text PRIMARY KEY DEFAULT uuidv7()::text NOT NULL,
	"user_id" text NOT NULL,
	"city_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "curator_application_status_known" CHECK ("curator_application"."status" in ('pending', 'approved', 'declined')),
	CONSTRAINT "curator_application_decided" CHECK (("curator_application"."status" = 'pending') = ("curator_application"."decided_at" is null)),
	CONSTRAINT "curator_application_note_length" CHECK (char_length("curator_application"."note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "spot_check" (
	"id" text PRIMARY KEY DEFAULT uuidv7()::text NOT NULL,
	"spot_id" text NOT NULL,
	"user_id" text NOT NULL,
	"answer" text NOT NULL,
	"accuracy" real,
	"at_spot" boolean DEFAULT false NOT NULL,
	"day" date DEFAULT (now() at time zone 'UTC')::date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spot_check_answer_known" CHECK ("spot_check"."answer" in ('skateable', 'visited', 'knobbed', 'gone')),
	CONSTRAINT "spot_check_accuracy" CHECK ("spot_check"."accuracy" is null or "spot_check"."accuracy" >= 0),
	CONSTRAINT "spot_check_at_spot" CHECK (not "spot_check"."at_spot" or "spot_check"."accuracy" is not null)
);
--> statement-breakpoint
ALTER TABLE "submission" ADD COLUMN "review_note" text;--> statement-breakpoint
ALTER TABLE "submission" ADD COLUMN "first_photos" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "submission" ADD COLUMN "approved_photo_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "city_editor" ADD COLUMN "granted_via" text DEFAULT 'script' NOT NULL;--> statement-breakpoint
ALTER TABLE "spot_video" ADD COLUMN "review_note" text;--> statement-breakpoint
ALTER TABLE "curator_application" ADD CONSTRAINT "curator_application_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "curator_application" ADD CONSTRAINT "curator_application_city_id_city_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."city"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "curator_application" ADD CONSTRAINT "curator_application_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spot_check" ADD CONSTRAINT "spot_check_spot_id_spot_id_fk" FOREIGN KEY ("spot_id") REFERENCES "public"."spot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spot_check" ADD CONSTRAINT "spot_check_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "curator_application_pending_unique" ON "curator_application" USING btree ("user_id","city_id") WHERE "curator_application"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "curator_application_pending_idx" ON "curator_application" USING btree ("created_at") WHERE "curator_application"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "curator_application_user_idx" ON "curator_application" USING btree ("user_id","city_id");--> statement-breakpoint
CREATE INDEX "curator_application_decided_by_idx" ON "curator_application" USING btree ("decided_by") WHERE "curator_application"."decided_by" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "spot_check_daily" ON "spot_check" USING btree ("spot_id","user_id","day");--> statement-breakpoint
CREATE INDEX "spot_check_user_idx" ON "spot_check" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "submission" ADD CONSTRAINT "submission_review_note_length" CHECK (char_length("submission"."review_note") <= 140);--> statement-breakpoint
ALTER TABLE "city_editor" ADD CONSTRAINT "city_editor_granted_via_known" CHECK ("city_editor"."granted_via" in ('script', 'application'));--> statement-breakpoint
ALTER TABLE "spot_video" ADD CONSTRAINT "spot_video_review_note_length" CHECK (char_length("spot_video"."review_note") <= 140);