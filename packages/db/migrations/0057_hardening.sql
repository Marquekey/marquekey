DROP INDEX "users_unverified_created_at";--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "is_vendor_creator" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "users_unverified_updated_at" ON "users" USING btree ("updated_at") WHERE not "users"."email_verified";