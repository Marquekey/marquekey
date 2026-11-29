CREATE TABLE "scim_users" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"user_id" text NOT NULL,
	"sso_connection_id" text NOT NULL,
	"external_id" text,
	"display_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scim_users_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "scim_users_vendor_user" UNIQUE("vendor_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "artifacts" DROP CONSTRAINT "artifacts_slug_format";--> statement-breakpoint
ALTER TABLE "artifacts" DROP CONSTRAINT "artifacts_channel_format";--> statement-breakpoint
ALTER TABLE "artifact_files" ADD COLUMN "purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "manifest_kid" text;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "manifest_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "manifest_renew_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scim_users" ADD CONSTRAINT "scim_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_users" ADD CONSTRAINT "scim_users_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_users" ADD CONSTRAINT "scim_users_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scim_users_connection_external" ON "scim_users" USING btree ("sso_connection_id","external_id");--> statement-breakpoint
CREATE INDEX "artifacts_manifest_due" ON "artifacts" USING btree ("status","manifest_renew_at");--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_slug_format" CHECK ("artifacts"."slug" ~ '^[a-z0-9][a-z0-9-]{0,39}$');--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_channel_format" CHECK ("artifacts"."channel" ~ '^[a-z0-9][a-z0-9-]{0,39}$');