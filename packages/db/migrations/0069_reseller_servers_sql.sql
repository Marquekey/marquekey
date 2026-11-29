CREATE OR REPLACE FUNCTION "reseller_exchange_vendor_id"("p_token_hash" text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog, pg_temp
  AS $$ SELECT "vendor_id" FROM "resellers" WHERE "exchange_token_hash" = "p_token_hash" $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "reseller_exchange_vendor_id"(text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'marquekey_api') THEN
    GRANT EXECUTE ON FUNCTION "reseller_exchange_vendor_id"(text) TO "marquekey_api";
  END IF;
END $$;
