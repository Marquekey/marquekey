CREATE TABLE "dev_listen_secrets" (
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"credential_kind" text NOT NULL,
	"credential_id" text NOT NULL,
	"secret_enc" text NOT NULL,
	"rotated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dev_listen_secrets_pk" PRIMARY KEY("vendor_id","mode","credential_kind","credential_id"),
	CONSTRAINT "dev_listen_secrets_mode" CHECK ("dev_listen_secrets"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$' and "dev_listen_secrets"."mode" <> 'live'),
	CONSTRAINT "dev_listen_secrets_credential_kind_known" CHECK ("dev_listen_secrets"."credential_kind" in ('cookie', 'cli', 'api_key')),
	CONSTRAINT "dev_listen_secrets_secret_enc_format" CHECK ("dev_listen_secrets"."secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "dev_listen_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"reseller_product_id" text,
	"session_id" text,
	"api_key_id" text,
	"events" text[] NOT NULL,
	"product_ids" text[],
	"connected_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dev_listen_sessions_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "dev_listen_sessions_mode" CHECK ("dev_listen_sessions"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$' and "dev_listen_sessions"."mode" <> 'live'),
	CONSTRAINT "dev_listen_sessions_one_credential" CHECK (("dev_listen_sessions"."session_id" is null) <> ("dev_listen_sessions"."api_key_id" is null)),
	CONSTRAINT "dev_listen_sessions_reseller_id_reseller_product_id" CHECK (("dev_listen_sessions"."reseller_id" is null) = ("dev_listen_sessions"."reseller_product_id" is null)),
	CONSTRAINT "dev_listen_sessions_reseller_product_ids" CHECK ("dev_listen_sessions"."reseller_id" is null or "dev_listen_sessions"."product_ids" is not distinct from array["dev_listen_sessions"."reseller_product_id"])
);
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ALTER COLUMN "webhook_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "listen_session_id" text;--> statement-breakpoint
ALTER TABLE "dev_listen_secrets" ADD CONSTRAINT "dev_listen_secrets_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_listen_sessions" ADD CONSTRAINT "dev_listen_sessions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_listen_sessions" ADD CONSTRAINT "dev_listen_sessions_resellers_fk" FOREIGN KEY ("vendor_id","reseller_product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_listen_sessions" ADD CONSTRAINT "dev_listen_sessions_api_keys_fk" FOREIGN KEY ("vendor_id","mode","api_key_id") REFERENCES "public"."api_keys"("vendor_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dev_listen_sessions_open" ON "dev_listen_sessions" USING btree ("vendor_id","mode") WHERE "dev_listen_sessions"."ended_at" is null;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_dev_listen_sessions_fk" FOREIGN KEY ("vendor_id","mode","listen_session_id") REFERENCES "public"."dev_listen_sessions"("vendor_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_listen" ON "webhook_deliveries" USING btree ("listen_session_id","created_at") WHERE "webhook_deliveries"."listen_session_id" is not null;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_one_target" CHECK (("webhook_deliveries"."webhook_id" is null) <> ("webhook_deliveries"."listen_session_id" is null));