CREATE TABLE "stripe_cancellations" (
	"stripe_subscription_id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"stripe_connection_id" text NOT NULL,
	"license_id" text,
	"order_id" text,
	"reason" text NOT NULL,
	"retry_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"failing_since" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_cancellations_mode" CHECK ("stripe_cancellations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "stripe_cancellations_reason_known" CHECK ("stripe_cancellations"."reason" in ('license_revoked', 'duplicate', 'order_mismatch')),
	CONSTRAINT "stripe_cancellations_attempts" CHECK ("stripe_cancellations"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "usage_daily_peaks" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"activation_id" text NOT NULL,
	"key" text NOT NULL,
	"day" timestamp with time zone NOT NULL,
	"peak" numeric NOT NULL,
	CONSTRAINT "usage_daily_peaks_pk" PRIMARY KEY("vendor_id","mode","activation_id","key","day"),
	CONSTRAINT "usage_daily_peaks_mode" CHECK ("usage_daily_peaks"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$')
);
--> statement-breakpoint
ALTER TABLE "brand_domains" DROP CONSTRAINT "brand_domains_host_key";--> statement-breakpoint
ALTER TABLE "cli_logins" ALTER COLUMN "secret_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "activations" ADD COLUMN "last_request_at" timestamp with time zone;--> statement-breakpoint
UPDATE "activations" SET "last_request_at" = "last_signature_at";--> statement-breakpoint
ALTER TABLE "cli_logins" ADD COLUMN "kind" text DEFAULT 'login' NOT NULL;--> statement-breakpoint
ALTER TABLE "cli_logins" ADD COLUMN "cli_session_id" text;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_orders_fk" FOREIGN KEY ("vendor_id","product_id","mode","order_id") REFERENCES "public"."orders"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_peaks" ADD CONSTRAINT "usage_daily_peaks_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_peaks" ADD CONSTRAINT "usage_daily_peaks_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_peaks" ADD CONSTRAINT "usage_daily_peaks_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stripe_cancellations_due" ON "stripe_cancellations" USING btree ("retry_at","created_at");--> statement-breakpoint
CREATE INDEX "usage_daily_peaks_vendor_mode_day" ON "usage_daily_peaks" USING btree ("vendor_id","mode","day");--> statement-breakpoint
CREATE INDEX "activations_vendor_mode_first_seen" ON "activations" USING btree ("vendor_id","mode",date_trunc('milliseconds', "first_seen_at" at time zone 'UTC'),"id");--> statement-breakpoint
CREATE UNIQUE INDEX "brand_domains_held_host" ON "brand_domains" USING btree ("host") WHERE "brand_domains"."status" in ('verified', 'failing');--> statement-breakpoint
CREATE INDEX "brand_domains_host" ON "brand_domains" USING btree ("host");--> statement-breakpoint
CREATE INDEX "cli_logins_cli_session_id" ON "cli_logins" USING btree ("cli_session_id");--> statement-breakpoint
CREATE INDEX "events_vendor_at_ms" ON "events" USING btree ("vendor_id",date_trunc('milliseconds', "at" at time zone 'UTC'),"id");--> statement-breakpoint
CREATE INDEX "licenses_vendor_mode_created" ON "licenses" USING btree ("vendor_id","mode",date_trunc('milliseconds', "created_at" at time zone 'UTC'),"id");--> statement-breakpoint
CREATE INDEX "request_logs_vendor_mode_at_ms" ON "request_logs" USING btree ("vendor_id","mode",date_trunc('milliseconds', "at" at time zone 'UTC'),"id");--> statement-breakpoint
ALTER TABLE "notification_events" DROP COLUMN "user_ids";--> statement-breakpoint
ALTER TABLE "notification_events" DROP COLUMN "excluded_user_ids";--> statement-breakpoint
ALTER TABLE "cli_logins" ADD CONSTRAINT "cli_logins_kind_known" CHECK ("cli_logins"."kind" in ('login', 'reauth'));--> statement-breakpoint
ALTER TABLE "cli_logins" ADD CONSTRAINT "cli_logins_kind_shape" CHECK (("cli_logins"."kind" = 'login') = ("cli_logins"."secret_hash" is not null and "cli_logins"."cli_session_id" is null));