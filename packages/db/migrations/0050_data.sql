ALTER TABLE "data_imports" DROP CONSTRAINT "data_imports_status_known";--> statement-breakpoint
ALTER TABLE "data_exports" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "data_exports" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "data_exports" ADD CONSTRAINT "data_exports_attempts" CHECK ("data_exports"."attempts" >= 0);--> statement-breakpoint
ALTER TABLE "data_imports" ADD CONSTRAINT "data_imports_status_known" CHECK ("data_imports"."status" in ('validating', 'ready', 'applying', 'applied', 'failed', 'expired'));