CREATE TABLE "test_data_purges" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text,
	"requested_by" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"step" text,
	"carry" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"deleted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "test_data_purges_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "test_data_purges_status_known" CHECK ("test_data_purges"."status" in ('pending', 'running', 'done')),
	CONSTRAINT "test_data_purges_finished" CHECK (("test_data_purges"."status" = 'done') = ("test_data_purges"."finished_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "product_hosts" DROP CONSTRAINT "product_hosts_host_key";--> statement-breakpoint
ALTER TABLE "license_documents" ADD COLUMN "src_host" text;--> statement-breakpoint
ALTER TABLE "product_features" ADD COLUMN "id" text;--> statement-breakpoint
UPDATE "product_features" AS t SET "id" = 'feat_' || (SELECT substr('01234567', (floor(random() * 8))::int + 1, 1) || string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', (floor(random() * 32))::int + 1, 1), '') FROM generate_series(1, 25 + 0 * length(t.vendor_id))) WHERE t."id" IS NULL;--> statement-breakpoint
ALTER TABLE "product_features" ALTER COLUMN "id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD COLUMN "last_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD COLUMN "failed_checks" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "product_limits" ADD COLUMN "id" text;--> statement-breakpoint
UPDATE "product_limits" AS t SET "id" = 'lim_' || (SELECT substr('01234567', (floor(random() * 8))::int + 1, 1) || string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', (floor(random() * 32))::int + 1, 1), '') FROM generate_series(1, 25 + 0 * length(t.vendor_id))) WHERE t."id" IS NULL;--> statement-breakpoint
ALTER TABLE "product_limits" ALTER COLUMN "id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "product_metadata_schemas" ADD COLUMN "id" text;--> statement-breakpoint
UPDATE "product_metadata_schemas" AS t SET "id" = 'msch_' || (SELECT substr('01234567', (floor(random() * 8))::int + 1, 1) || string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', (floor(random() * 32))::int + 1, 1), '') FROM generate_series(1, 25 + 0 * length(t.vendor_id))) WHERE t."id" IS NULL;--> statement-breakpoint
ALTER TABLE "product_metadata_schemas" ALTER COLUMN "id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "test_data_purges_open" ON "test_data_purges" USING btree ("created_at") WHERE "test_data_purges"."status" <> 'done';--> statement-breakpoint
CREATE UNIQUE INDEX "product_hosts_serving_host" ON "product_hosts" USING btree ("host") WHERE "product_hosts"."verified_at" is not null or "product_hosts"."alias_until" is not null;--> statement-breakpoint
ALTER TABLE "product_features" ADD CONSTRAINT "product_features_id_key" UNIQUE("id");--> statement-breakpoint
ALTER TABLE "product_features" ADD CONSTRAINT "product_features_vendor_product_tk" UNIQUE("vendor_id","product_id","id");--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_vendor_product_host" UNIQUE("vendor_id","product_id","host");--> statement-breakpoint
ALTER TABLE "product_limits" ADD CONSTRAINT "product_limits_id_key" UNIQUE("id");--> statement-breakpoint
ALTER TABLE "product_limits" ADD CONSTRAINT "product_limits_vendor_product_tk" UNIQUE("vendor_id","product_id","id");--> statement-breakpoint
ALTER TABLE "product_metadata_schemas" ADD CONSTRAINT "product_metadata_schemas_id_key" UNIQUE("id");--> statement-breakpoint
ALTER TABLE "product_metadata_schemas" ADD CONSTRAINT "product_metadata_schemas_vendor_product_tk" UNIQUE("vendor_id","product_id","id");--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_failed_checks" CHECK ("product_hosts"."failed_checks" >= 0);--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_retired_alias" CHECK ("product_hosts"."retired_at" is null or "product_hosts"."alias_until" is not null);