DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_reseller_members_fk') THEN
    ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_reseller_members_fk"
      FOREIGN KEY ("vendor_id", "reseller_id", "reseller_creator_id")
      REFERENCES "reseller_members" ("vendor_id", "reseller_id", "user_id") ON DELETE SET NULL ("reseller_creator_id");
  END IF;
END $$;
