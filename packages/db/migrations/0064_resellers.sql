ALTER TABLE "api_keys" ADD COLUMN "reseller_creator_id" text;--> statement-breakpoint
ALTER TABLE "reseller_members" ADD CONSTRAINT "reseller_members_vendor_reseller_user" UNIQUE("vendor_id","reseller_id","user_id");--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_reseller_creator" CHECK ("api_keys"."reseller_id" is null or "api_keys"."created_by" is null);--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_reseller_creator_scope" CHECK ("api_keys"."reseller_creator_id" is null or "api_keys"."reseller_id" is not null);