ALTER TABLE "plans" DROP CONSTRAINT "plans_vendor_product_mode_slug";--> statement-breakpoint
DROP INDEX "customers_external_ref";--> statement-breakpoint
ALTER TABLE "provider_mappings" ADD COLUMN "purged_before" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_scope_external_ref" ON "customers" USING btree ("vendor_id","mode","reseller_scope","external_ref") WHERE "customers"."external_ref" is not null;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_vendor_product_mode_scope_slug" UNIQUE("vendor_id","product_id","mode","reseller_scope","slug");