DROP POLICY IF EXISTS "vendor_isolation" ON "products";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "products" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "product_modes";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_modes" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "product_features";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_features" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "product_limits";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_limits" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "product_metadata_schemas";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_metadata_schemas" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "plans";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "plans" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "plan_entitlements";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "plan_entitlements" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "plan_store_terms";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "plan_store_terms" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "prices";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "prices" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "addons";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "addons" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "support_levels";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "support_levels" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "customers";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "customers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "contacts";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "contacts" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "licenses";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "licenses" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "license_documents";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "license_documents" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "license_overrides";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "license_overrides" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "license_commercial";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "license_commercial" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "license_bulk_operations";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "license_bulk_operations" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "offline_requests";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "offline_requests" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "activations";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "activations" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "webhooks";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "webhooks" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "webhook_deliveries";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "webhook_deliveries" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "orders";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "orders" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "subscriptions";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "subscriptions" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "store_customers";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "store_customers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "store_magic_links";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "store_magic_links" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "store_settings";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "store_settings" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "store_plans";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "store_plans" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "stripe_customers";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "stripe_customers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "stripe_cancellations";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "stripe_cancellations" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "trials";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "trials" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "trial_claims";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "trial_claims" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "trial_abuse_signals";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "trial_abuse_signals" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "sales_contacts";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "sales_contacts" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "portal_offline_uploads";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "portal_offline_uploads" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "brands";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "brands" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "brand_assets";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "brand_assets" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "brand_palette_tokens";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "brand_palette_tokens" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "resellers";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "resellers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "usage_reports";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_reports" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "usage_daily_peaks";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_daily_peaks" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DO $$
DECLARE fn regprocedure; configured boolean;
BEGIN
  FOR fn, configured IN SELECT p.oid::regprocedure, p.proconfig IS NOT NULL FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY['copy_truncate_triggers', 'ensure_month_partitions', 'ensure_month_partitions_at', 'drop_month_partitions_before', 'ensure_day_partitions', 'drop_day_partitions_before'])
  LOOP
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER', fn);
    IF NOT configured THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_catalog, pg_temp', fn);
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', fn);
  END LOOP;
END $$;
