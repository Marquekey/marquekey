DROP POLICY IF EXISTS "vendor_isolation" ON "reseller_issuer_certificates";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "reseller_issuer_certificates" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
DROP POLICY IF EXISTS "vendor_isolation" ON "distribution_issuer_certificates";
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_issuer_certificates" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
