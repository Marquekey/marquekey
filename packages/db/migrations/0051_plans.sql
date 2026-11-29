ALTER TABLE "vendor_subscriptions" ADD COLUMN "current_period_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vendors" ADD COLUMN "previous_slug" text;--> statement-breakpoint
ALTER TABLE "vendors" ADD COLUMN "slug_alias_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vendors" ADD COLUMN "slug_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_previous_slug_key" UNIQUE("previous_slug");--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_previous_slug_format" CHECK ("vendors"."previous_slug" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$');--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_previous_slug_slug_alias_until" CHECK (("vendors"."previous_slug" is null) = ("vendors"."slug_alias_until" is null));