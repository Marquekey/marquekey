DROP POLICY IF EXISTS "vendor_isolation" ON "audit_export_parts";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "audit_export_parts" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
