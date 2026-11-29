ALTER TABLE "resellers" DROP CONSTRAINT IF EXISTS "resellers_product_hosts_fk";
--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_product_hosts_fk" FOREIGN KEY ("vendor_id","product_id","mode","src_host_id") REFERENCES "public"."product_hosts"("vendor_id","product_id","mode","id");
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "reseller_issuers";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "reseller_issuers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "distribution_issuers";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_issuers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "distribution_brand_schemas";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_brand_schemas" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "distribution_brands";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_brands" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "distribution_brand_versions";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_brand_versions" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "distribution_brand_assets";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_brand_assets" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "emission_reports";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "emission_reports" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "environments";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "environments" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "floating_leases";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "floating_leases" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "relays";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "relays" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "airgap_batches";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "airgap_batches" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "role_definitions";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "role_definitions" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "product_role_grants";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_role_grants" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "sso_identities";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "sso_identities" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "scim_groups";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "scim_groups" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "scim_group_members";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "scim_group_members" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "scim_group_mappings";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "scim_group_mappings" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "audit_settings";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "audit_settings" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "audit_chain";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "audit_chain" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "audit_exports";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "audit_exports" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "siem_destinations";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "siem_destinations" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "report_runs";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "report_runs" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "brand_assignments";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "brand_assignments" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "kms_keys";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "kms_keys" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
