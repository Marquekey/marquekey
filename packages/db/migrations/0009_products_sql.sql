DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'test_data_purges_memberships_fk') THEN
    ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_memberships_fk" FOREIGN KEY ("vendor_id", "requested_by")
      REFERENCES "memberships" ("vendor_id", "user_id") ON DELETE SET NULL ("requested_by");
  END IF;
END $$;
