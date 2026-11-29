ALTER TABLE "siem_destinations" ADD COLUMN "name" text NOT NULL;--> statement-breakpoint
ALTER TABLE "siem_destinations" ADD COLUMN "failing_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "siem_destinations" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "siem_destinations" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "siem_destinations" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "siem_destinations_due" ON "siem_destinations" USING btree ("status","next_attempt_at");--> statement-breakpoint
ALTER TABLE "siem_destinations" ADD CONSTRAINT "siem_destinations_attempts" CHECK ("siem_destinations"."attempts" >= 0);