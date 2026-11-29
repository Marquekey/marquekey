DROP POLICY IF EXISTS "vendor_isolation" ON "usage_meters";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_meters" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "usage_alert_rules";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_alert_rules" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));

--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "usage_periods";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_periods" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "usage_invoice_items";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_invoice_items" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
