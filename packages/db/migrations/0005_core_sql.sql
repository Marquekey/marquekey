DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_memberships_fk') THEN
    ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_memberships_fk" FOREIGN KEY ("vendor_id", "created_by")
      REFERENCES "memberships" ("vendor_id", "user_id") ON DELETE SET NULL ("created_by");
  END IF;
END $$;

--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invitations_memberships_fk') THEN
    ALTER TABLE "invitations" ADD CONSTRAINT "invitations_memberships_fk" FOREIGN KEY ("vendor_id", "invited_by")
      REFERENCES "memberships" ("vendor_id", "user_id") ON DELETE SET NULL ("invited_by");
  END IF;
END $$;
