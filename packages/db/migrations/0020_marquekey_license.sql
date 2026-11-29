ALTER TABLE "instance_license" ADD COLUMN "storage_enc" text;--> statement-breakpoint
ALTER TABLE "instance_license" ADD COLUMN "storage_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_license" ADD CONSTRAINT "instance_license_storage_enc_format" CHECK ("instance_license"."storage_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$');