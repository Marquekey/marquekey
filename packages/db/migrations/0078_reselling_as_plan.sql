DROP INDEX "invitations_one_pending_per_email";--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "reseller_id" text;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "mode" text;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "reseller_role" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "sold_reseller_id" text;--> statement-breakpoint
ALTER TABLE "resellers" ADD COLUMN "paid_through_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "resellers" ADD COLUMN "renewal_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_resellers_fk" FOREIGN KEY ("vendor_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_sold_reseller_fk" FOREIGN KEY ("vendor_id","product_id","mode","sold_reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "resellers_renewal_requested" ON "resellers" USING btree ("renewal_requested_at") WHERE "resellers"."renewal_requested_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_one_pending_per_email" ON "invitations" USING btree ("vendor_id",lower("email"),coalesce("reseller_id", '')) WHERE "invitations"."accepted_at" is null and "invitations"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_mode" CHECK ("invitations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$');--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_reseller_role" CHECK (("invitations"."reseller_id" is null) = ("invitations"."reseller_role" is null));--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_reseller_mode" CHECK (("invitations"."reseller_id" is null) = ("invitations"."mode" is null));