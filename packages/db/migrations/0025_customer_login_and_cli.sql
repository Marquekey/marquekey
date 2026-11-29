CREATE TABLE "cli_logins" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text,
	"secret_hash" text NOT NULL,
	"user_code" text NOT NULL,
	"client_name" text NOT NULL,
	"client_version" text NOT NULL,
	"hostname" text NOT NULL,
	"os" text NOT NULL,
	"arch" text NOT NULL,
	"ip_truncated" text,
	"requested_mode" text NOT NULL,
	"status" text NOT NULL,
	"approved_by" text,
	"approved_session_id" text,
	"approved_at" timestamp with time zone,
	"last_polled_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cli_logins_secret_hash_key" UNIQUE("secret_hash"),
	CONSTRAINT "cli_logins_status_known" CHECK ("cli_logins"."status" in ('pending', 'approved', 'denied', 'redeemed')),
	CONSTRAINT "cli_logins_requested_mode_known" CHECK ("cli_logins"."requested_mode" in ('test', 'live')),
	CONSTRAINT "cli_logins_secret_hash_format" CHECK ("cli_logins"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "cli_logins_user_code_format" CHECK ("cli_logins"."user_code" ~ '^[BCDFGHJKLMNPQRSTVWXZ]{8}$'),
	CONSTRAINT "cli_logins_expires_after_creation" CHECK ("cli_logins"."expires_at" > "cli_logins"."created_at"),
	CONSTRAINT "cli_logins_approval" CHECK (("cli_logins"."status" in ('approved', 'redeemed')) = ("cli_logins"."vendor_id" is not null and "cli_logins"."approved_by" is not null and "cli_logins"."approved_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "store_magic_links" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"email" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_magic_links_mode" CHECK ("store_magic_links"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "store_magic_links_token_hash_format" CHECK ("store_magic_links"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "store_magic_links_expires_after_creation" CHECK ("store_magic_links"."expires_at" > "store_magic_links"."created_at")
);
--> statement-breakpoint
ALTER TABLE "cli_logins" ADD CONSTRAINT "cli_logins_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_logins" ADD CONSTRAINT "cli_logins_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_magic_links" ADD CONSTRAINT "store_magic_links_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cli_logins_pending_user_code" ON "cli_logins" USING btree ("user_code") WHERE "cli_logins"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "cli_logins_expires_at" ON "cli_logins" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "cli_logins_vendor_id" ON "cli_logins" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "store_magic_links_expires" ON "store_magic_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "store_sessions_expires" ON "store_sessions" USING btree ("expires_at");