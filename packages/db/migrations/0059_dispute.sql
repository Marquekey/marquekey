ALTER TABLE "usage_periods" ADD COLUMN "dispute_resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD COLUMN "dispute_resolution" text;