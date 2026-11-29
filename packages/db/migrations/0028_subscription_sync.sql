ALTER TABLE "subscriptions" ADD COLUMN "sync_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "sync_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "sync_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "sync_failing_since" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "subscriptions_sync_requested" ON "subscriptions" USING btree ("sync_retry_at","sync_requested_at") WHERE "subscriptions"."sync_requested_at" is not null;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_sync_attempts" CHECK ("subscriptions"."sync_attempts" >= 0);