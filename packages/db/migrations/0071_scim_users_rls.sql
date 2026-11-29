DROP POLICY IF EXISTS "vendor_isolation" ON "scim_users";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "scim_users" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
