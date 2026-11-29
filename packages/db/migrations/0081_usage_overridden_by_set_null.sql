DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'usage_periods_overridden_by_fk') THEN
    ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_overridden_by_fk" FOREIGN KEY ("vendor_id", "overridden_by")
      REFERENCES "memberships" ("vendor_id", "user_id") ON DELETE SET NULL ("overridden_by");
  END IF;
END $$;
