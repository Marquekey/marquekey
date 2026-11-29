ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_deliveries_memberships_fk";
--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_memberships_fk";
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_memberships_fk";
--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "reseller_id" text;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "vendor_member" text GENERATED ALWAYS AS (case when "reseller_id" is null then "user_id" end) STORED;--> statement-breakpoint
ALTER TABLE "notification_events" ADD COLUMN "reseller_id" text;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "reseller_id" text;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "reseller_scope" text GENERATED ALWAYS AS (coalesce("reseller_id", '')) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "vendor_member" text GENERATED ALWAYS AS (case when "reseller_id" is null then "user_id" end) STORED;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "reseller_id" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "vendor_member" text GENERATED ALWAYS AS (case when "reseller_id" is null then "user_id" end) STORED;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_reseller_members_fk" FOREIGN KEY ("vendor_id","reseller_id","user_id") REFERENCES "public"."reseller_members"("vendor_id","reseller_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_memberships_fk" FOREIGN KEY ("vendor_id","vendor_member") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_reseller_members_fk" FOREIGN KEY ("vendor_id","reseller_id","user_id") REFERENCES "public"."reseller_members"("vendor_id","reseller_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_memberships_fk" FOREIGN KEY ("vendor_id","vendor_member") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_reseller_members_fk" FOREIGN KEY ("vendor_id","reseller_id","user_id") REFERENCES "public"."reseller_members"("vendor_id","reseller_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_memberships_fk" FOREIGN KEY ("vendor_id","vendor_member") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_pk";
--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_pk" PRIMARY KEY("user_id","vendor_id","reseller_scope","event_type");--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_one_recipient" CHECK (("notification_deliveries"."reseller_id" is null) = ("notification_deliveries"."vendor_member" is not null));--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_one_recipient" CHECK (("notification_preferences"."reseller_id" is null) = ("notification_preferences"."vendor_member" is not null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_one_recipient" CHECK (("notifications"."reseller_id" is null) = ("notifications"."vendor_member" is not null));