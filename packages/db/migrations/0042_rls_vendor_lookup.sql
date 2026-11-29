CREATE OR REPLACE FUNCTION "license_vendor_id"("p_license_id" text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog, pg_temp
  AS $$ SELECT "vendor_id" FROM "licenses" WHERE "id" = "p_license_id" $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "product_vendor_id"("p_product_id" text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog, pg_temp
  AS $$ SELECT "vendor_id" FROM "products" WHERE "id" = "p_product_id" $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "license_vendor_id"(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "product_vendor_id"(text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'marquekey_api') THEN
    GRANT EXECUTE ON FUNCTION "license_vendor_id"(text) TO "marquekey_api";
    GRANT EXECUTE ON FUNCTION "product_vendor_id"(text) TO "marquekey_api";
  END IF;
END $$;
