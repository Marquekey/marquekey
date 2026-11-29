CREATE TABLE "usage_alert_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"target" text NOT NULL,
	"key" text NOT NULL,
	"threshold_percent" integer NOT NULL,
	"notify" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_alert_rules_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "usage_alert_rules_mode" CHECK ("usage_alert_rules"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "usage_alert_rules_target_known" CHECK ("usage_alert_rules"."target" in ('meter', 'limit')),
	CONSTRAINT "usage_alert_rules_notify_known" CHECK ("usage_alert_rules"."notify" in ('vendor', 'customer', 'both')),
	CONSTRAINT "usage_alert_rules_threshold" CHECK ("usage_alert_rules"."threshold_percent" between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "usage_meters" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"key" text NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"unit_labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"billing_mode" text DEFAULT 'true_up' NOT NULL,
	"included_default" integer,
	"unit_amount" integer,
	"min_quantity" integer DEFAULT 0 NOT NULL,
	"max_quantity" integer,
	"adjust_next_period" boolean DEFAULT true NOT NULL,
	"bill_final_period" boolean DEFAULT true NOT NULL,
	"hold_on_dispute" boolean DEFAULT false NOT NULL,
	"floor_from_limit" boolean DEFAULT false NOT NULL,
	"stripe_product_ids" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "usage_meters_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "usage_meters_mode" CHECK ("usage_meters"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "usage_meters_billing_mode_known" CHECK ("usage_meters"."billing_mode" in ('true_up')),
	CONSTRAINT "usage_meters_status_known" CHECK ("usage_meters"."status" in ('active', 'archiving', 'archived')),
	CONSTRAINT "usage_meters_included_default" CHECK ("usage_meters"."included_default" is null or "usage_meters"."included_default" >= 0),
	CONSTRAINT "usage_meters_unit_amount" CHECK ("usage_meters"."unit_amount" is null or "usage_meters"."unit_amount" >= 0),
	CONSTRAINT "usage_meters_min_quantity" CHECK ("usage_meters"."min_quantity" >= 0),
	CONSTRAINT "usage_meters_max_quantity" CHECK ("usage_meters"."max_quantity" is null or "usage_meters"."max_quantity" >= "usage_meters"."min_quantity")
);
--> statement-breakpoint
CREATE TABLE "usage_invoice_items" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"usage_period_id" text NOT NULL,
	"stripe_connection_id" text NOT NULL,
	"stripe_invoice_id" text NOT NULL,
	"stripe_invoice_item_id" text,
	"amount" integer NOT NULL,
	"currency" text NOT NULL,
	"units" numeric NOT NULL,
	"kind" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_invoice_items_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "usage_invoice_items_idempotency_key" UNIQUE("idempotency_key"),
	CONSTRAINT "usage_invoice_items_mode" CHECK ("usage_invoice_items"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "usage_invoice_items_kind_known" CHECK ("usage_invoice_items"."kind" in ('renewal_draft', 'separate_invoice', 'final', 'prepaid_adjustment')),
	CONSTRAINT "usage_invoice_items_units" CHECK ("usage_invoice_items"."units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "usage_periods" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"meter_id" text NOT NULL,
	"subscription_id" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"billing_path" text,
	"renewal_invoice_id" text,
	"unit_amount" integer,
	"months" numeric(8, 4) DEFAULT 1 NOT NULL,
	"discount_percent" numeric(5, 2) DEFAULT 0 NOT NULL,
	"alerts_sent" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"daily" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"observed_max" numeric DEFAULT 0 NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	"included" numeric DEFAULT 0 NOT NULL,
	"prepaid_quantity" numeric DEFAULT 0 NOT NULL,
	"overage_units" numeric DEFAULT 0 NOT NULL,
	"override_value" numeric,
	"override_reason" text,
	"overridden_by" text,
	"disputed_at" timestamp with time zone,
	"dispute_message" text,
	"anomalies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "usage_periods_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "usage_periods_window" UNIQUE("license_id","meter_id","starts_at"),
	CONSTRAINT "usage_periods_mode" CHECK ("usage_periods"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "usage_periods_status_known" CHECK ("usage_periods"."status" in ('open', 'closing', 'billing', 'invoiced', 'exported', 'skipped', 'failed')),
	CONSTRAINT "usage_periods_billing_path_known" CHECK ("usage_periods"."billing_path" in ('renewal_draft', 'separate_invoice', 'final')),
	CONSTRAINT "usage_periods_range" CHECK ("usage_periods"."ends_at" > "usage_periods"."starts_at"),
	CONSTRAINT "usage_periods_unit_amount" CHECK ("usage_periods"."unit_amount" is null or "usage_periods"."unit_amount" >= 0),
	CONSTRAINT "usage_periods_months" CHECK ("usage_periods"."months" > 0),
	CONSTRAINT "usage_periods_discount_percent" CHECK ("usage_periods"."discount_percent" between 0 and 100),
	CONSTRAINT "usage_periods_quantities" CHECK ("usage_periods"."observed_max" >= 0 and "usage_periods"."included" >= 0 and "usage_periods"."prepaid_quantity" >= 0 and "usage_periods"."overage_units" >= 0),
	CONSTRAINT "usage_periods_override_value" CHECK ("usage_periods"."override_value" is null or "usage_periods"."override_value" >= 0)
);
--> statement-breakpoint
ALTER TABLE "usage_alert_rules" ADD CONSTRAINT "usage_alert_rules_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_alert_rules" ADD CONSTRAINT "usage_alert_rules_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_alert_rules" ADD CONSTRAINT "usage_alert_rules_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_meters" ADD CONSTRAINT "usage_meters_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_meters" ADD CONSTRAINT "usage_meters_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_meters" ADD CONSTRAINT "usage_meters_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_invoice_items" ADD CONSTRAINT "usage_invoice_items_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_invoice_items" ADD CONSTRAINT "usage_invoice_items_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_invoice_items" ADD CONSTRAINT "usage_invoice_items_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_invoice_items" ADD CONSTRAINT "usage_invoice_items_usage_periods_fk" FOREIGN KEY ("vendor_id","product_id","mode","usage_period_id") REFERENCES "public"."usage_periods"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_invoice_items" ADD CONSTRAINT "usage_invoice_items_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_usage_meters_fk" FOREIGN KEY ("vendor_id","product_id","mode","meter_id") REFERENCES "public"."usage_meters"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_subscriptions_fk" FOREIGN KEY ("vendor_id","product_id","mode","subscription_id") REFERENCES "public"."subscriptions"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_overridden_by_fk" FOREIGN KEY ("vendor_id","overridden_by") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "usage_meters_live_key" ON "usage_meters" USING btree ("vendor_id","product_id","mode","key") WHERE "usage_meters"."status" in ('active', 'archiving');--> statement-breakpoint
CREATE UNIQUE INDEX "usage_invoice_items_one_charge" ON "usage_invoice_items" USING btree ("usage_period_id") WHERE "usage_invoice_items"."kind" in ('renewal_draft', 'separate_invoice', 'final');--> statement-breakpoint
CREATE INDEX "usage_invoice_items_period" ON "usage_invoice_items" USING btree ("usage_period_id");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_periods_one_open" ON "usage_periods" USING btree ("license_id","meter_id") WHERE "usage_periods"."status" = 'open';--> statement-breakpoint
CREATE INDEX "usage_periods_vendor_status_ends" ON "usage_periods" USING btree ("vendor_id","status","ends_at");--> statement-breakpoint
CREATE INDEX "usage_periods_subscription" ON "usage_periods" USING btree ("subscription_id");