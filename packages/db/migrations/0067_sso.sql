ALTER TABLE "auth_policies" ADD COLUMN "sso_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "sso_connection_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "idp_mfa" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "provisioned_by_connection_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sessions_sso_connection_id" ON "sessions" USING btree ("sso_connection_id");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_sso_connection" CHECK (("sessions"."auth_method" = 'sso') = ("sessions"."sso_connection_id" is not null and "sessions"."vendor_id" is not null));