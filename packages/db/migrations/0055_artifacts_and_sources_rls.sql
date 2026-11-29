DROP POLICY IF EXISTS "vendor_isolation" ON "artifacts";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "artifacts" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "artifact_files";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "artifact_files" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "artifact_storage";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "artifact_storage" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "artifact_downloads";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "artifact_downloads" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));

--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "provider_mappings";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "provider_mappings" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "provider_subscriptions";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "provider_subscriptions" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
