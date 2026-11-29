CREATE TABLE "audit_export_parts" (
	"vendor_id" text NOT NULL,
	"audit_export_id" text NOT NULL,
	"seq" integer NOT NULL,
	"is_last" boolean NOT NULL,
	"bytes_enc" text NOT NULL,
	CONSTRAINT "audit_export_parts_pk" PRIMARY KEY("audit_export_id","seq"),
	CONSTRAINT "audit_export_parts_bytes_enc_format" CHECK ("audit_export_parts"."bytes_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "audit_export_parts_seq" CHECK ("audit_export_parts"."seq" >= 0)
);
--> statement-breakpoint
ALTER TABLE "audit_exports" DROP CONSTRAINT "audit_exports_bytes_enc_format";--> statement-breakpoint
ALTER TABLE "audit_exports" DROP CONSTRAINT "audit_exports_ready_file";--> statement-breakpoint
ALTER TABLE "audit_export_parts" ADD CONSTRAINT "audit_export_parts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_export_parts" ADD CONSTRAINT "audit_export_parts_audit_exports_fk" FOREIGN KEY ("vendor_id","audit_export_id") REFERENCES "public"."audit_exports"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_exports" DROP COLUMN "bytes_enc";--> statement-breakpoint
ALTER TABLE "audit_exports" ADD CONSTRAINT "audit_exports_ready_file" CHECK ("audit_exports"."status" <> 'ready' or "audit_exports"."file_sha256" is not null);