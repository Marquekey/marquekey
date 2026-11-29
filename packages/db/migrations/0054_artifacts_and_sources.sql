CREATE TABLE "artifact_downloads" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"artifact_file_id" text NOT NULL,
	"license_id" text,
	"activation_id" text,
	"store_customer_id" text,
	"via" text NOT NULL,
	"ip_truncated" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_downloads_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "artifact_downloads_mode" CHECK ("artifact_downloads"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "artifact_downloads_via_known" CHECK ("artifact_downloads"."via" in ('instance', 'portal', 'api', 'public')),
	CONSTRAINT "artifact_downloads_activation" CHECK ("artifact_downloads"."activation_id" is null or "artifact_downloads"."license_id" is not null),
	CONSTRAINT "artifact_downloads_license" CHECK ("artifact_downloads"."license_id" is not null or "artifact_downloads"."via" in ('api', 'public'))
);
--> statement-breakpoint
CREATE TABLE "artifact_files" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"artifact_id" text NOT NULL,
	"platform" text NOT NULL,
	"reseller_id" text,
	"reseller_scope" text GENERATED ALWAYS AS (coalesce("reseller_id", '')) STORED NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text NOT NULL,
	"storage" text NOT NULL,
	"storage_key" text NOT NULL,
	"uploaded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_files_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "artifact_files_mode" CHECK ("artifact_files"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "artifact_files_storage_known" CHECK ("artifact_files"."storage" in ('local', 's3')),
	CONSTRAINT "artifact_files_platform_format" CHECK ("artifact_files"."platform" ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
	CONSTRAINT "artifact_files_sha256_format" CHECK ("artifact_files"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "artifact_files_size" CHECK ("artifact_files"."size" > 0),
	CONSTRAINT "artifact_files_storage_key_prefix" CHECK (starts_with("artifact_files"."storage_key", "artifact_files"."mode" || '/' || "artifact_files"."product_id" || '/'))
);
--> statement-breakpoint
CREATE TABLE "artifact_storage" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"credentials_enc" text,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_storage_kind_known" CHECK ("artifact_storage"."kind" in ('local', 's3')),
	CONSTRAINT "artifact_storage_credentials_enc_format" CHECK ("artifact_storage"."credentials_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "artifact_storage_credentials" CHECK (("artifact_storage"."kind" = 's3') = ("artifact_storage"."credentials_enc" is not null))
);
--> statement-breakpoint
CREATE TABLE "artifacts" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"manifests" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"channel" text NOT NULL,
	"version" text NOT NULL,
	"notes_md" text DEFAULT '' NOT NULL,
	"access" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"yanked_at" timestamp with time zone,
	"yank_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifacts_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "artifacts_mode" CHECK ("artifacts"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "artifacts_status_known" CHECK ("artifacts"."status" in ('draft', 'published', 'yanked')),
	CONSTRAINT "artifacts_slug_format" CHECK ("artifacts"."slug" ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
	CONSTRAINT "artifacts_channel_format" CHECK ("artifacts"."channel" ~ '^[a-z0-9][a-z0-9._-]{0,31}$'),
	CONSTRAINT "artifacts_version_format" CHECK ("artifacts"."version" ~ '^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$'),
	CONSTRAINT "artifacts_published_at" CHECK (("artifacts"."status" = 'draft') = ("artifacts"."published_at" is null)),
	CONSTRAINT "artifacts_yanked" CHECK (("artifacts"."status" = 'yanked') = ("artifacts"."yanked_at" is not null)),
	CONSTRAINT "artifacts_yank_reason" CHECK ("artifacts"."yank_reason" is null or "artifacts"."status" = 'yanked')
);
--> statement-breakpoint
CREATE TABLE "payment_providers" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"kind" text NOT NULL,
	"account_label" text NOT NULL,
	"api_key_enc" text,
	"webhook_secret_enc" text,
	"webhook_endpoint_id" text,
	"environment" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"connected_at" timestamp with time zone NOT NULL,
	"last_swept_at" timestamp with time zone,
	"purged_before" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "payment_providers_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "payment_providers_mode" CHECK ("payment_providers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "payment_providers_kind_known" CHECK ("payment_providers"."kind" in ('paddle', 'lemonsqueezy', 'polar')),
	CONSTRAINT "payment_providers_environment_known" CHECK ("payment_providers"."environment" in ('sandbox', 'production')),
	CONSTRAINT "payment_providers_status_known" CHECK ("payment_providers"."status" in ('active', 'error', 'revoked', 'deleted')),
	CONSTRAINT "payment_providers_api_key_enc_format" CHECK ("payment_providers"."api_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "payment_providers_webhook_secret_enc_format" CHECK ("payment_providers"."webhook_secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "payment_providers_environment" CHECK (("payment_providers"."environment" = 'sandbox') = ("payment_providers"."mode" <> 'live')),
	CONSTRAINT "payment_providers_deleted_at" CHECK (("payment_providers"."status" = 'deleted') = ("payment_providers"."deleted_at" is not null)),
	CONSTRAINT "payment_providers_secrets" CHECK (("payment_providers"."status" <> 'deleted') = ("payment_providers"."api_key_enc" is not null and "payment_providers"."webhook_secret_enc" is not null))
);
--> statement-breakpoint
CREATE TABLE "provider_events" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"provider_id" text NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" text NOT NULL,
	"object_ref" text,
	"purchase_ref" text,
	"amount" bigint,
	"currency" text,
	CONSTRAINT "provider_events_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "provider_events_mode" CHECK ("provider_events"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "provider_events_result_known" CHECK ("provider_events"."result" in ('applied', 'ignored', 'unmapped', 'pending_purchase', 'mismatch', 'error')),
	CONSTRAINT "provider_events_currency_format" CHECK ("provider_events"."currency" ~ '^[a-z]{3}$'),
	CONSTRAINT "provider_events_amount" CHECK (("provider_events"."amount" is null) = ("provider_events"."currency" is null) and ("provider_events"."amount" is null or "provider_events"."amount" >= 0))
);
--> statement-breakpoint
CREATE TABLE "provider_mappings" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"provider_id" text NOT NULL,
	"external_ref" text NOT NULL,
	"plan_id" text NOT NULL,
	"instances" integer DEFAULT 1 NOT NULL,
	"addons" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"support_level_key" text,
	"interval" text,
	"perpetual" boolean DEFAULT false NOT NULL,
	"checkout_url" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_mappings_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "provider_mappings_mode" CHECK ("provider_mappings"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "provider_mappings_interval_known" CHECK ("provider_mappings"."interval" in ('P1M', 'P3M', 'P6M', 'P1Y')),
	CONSTRAINT "provider_mappings_support_level_key_format" CHECK ("provider_mappings"."support_level_key" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "provider_mappings_checkout_url_format" CHECK ("provider_mappings"."checkout_url" ~ '^https://'),
	CONSTRAINT "provider_mappings_instances" CHECK ("provider_mappings"."instances" >= 1),
	CONSTRAINT "provider_mappings_perpetual_interval" CHECK (not "provider_mappings"."perpetual" or "provider_mappings"."interval" is null)
);
--> statement-breakpoint
CREATE TABLE "provider_subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"provider_id" text NOT NULL,
	"license_id" text NOT NULL,
	"external_subscription_id" text NOT NULL,
	"external_customer_id" text NOT NULL,
	"status" text NOT NULL,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone,
	CONSTRAINT "provider_subscriptions_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "provider_subscriptions_mode" CHECK ("provider_subscriptions"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "provider_subscriptions_status_known" CHECK ("provider_subscriptions"."status" in ('trialing', 'active', 'past_due', 'paused', 'canceled'))
);
--> statement-breakpoint
ALTER TABLE "artifact_downloads" ADD CONSTRAINT "artifact_downloads_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_downloads" ADD CONSTRAINT "artifact_downloads_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_downloads" ADD CONSTRAINT "artifact_downloads_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_downloads" ADD CONSTRAINT "artifact_downloads_artifact_files_fk" FOREIGN KEY ("vendor_id","product_id","mode","artifact_file_id") REFERENCES "public"."artifact_files"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_downloads" ADD CONSTRAINT "artifact_downloads_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_downloads" ADD CONSTRAINT "artifact_downloads_activations_fk" FOREIGN KEY ("vendor_id","product_id","mode","activation_id") REFERENCES "public"."activations"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_downloads" ADD CONSTRAINT "artifact_downloads_store_customers_fk" FOREIGN KEY ("vendor_id","mode","store_customer_id") REFERENCES "public"."store_customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_files" ADD CONSTRAINT "artifact_files_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_files" ADD CONSTRAINT "artifact_files_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_files" ADD CONSTRAINT "artifact_files_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_files" ADD CONSTRAINT "artifact_files_artifacts_fk" FOREIGN KEY ("vendor_id","product_id","mode","artifact_id") REFERENCES "public"."artifacts"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_files" ADD CONSTRAINT "artifact_files_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_storage" ADD CONSTRAINT "artifact_storage_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_providers" ADD CONSTRAINT "payment_providers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_events" ADD CONSTRAINT "provider_events_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_events" ADD CONSTRAINT "provider_events_payment_providers_fk" FOREIGN KEY ("vendor_id","mode","provider_id") REFERENCES "public"."payment_providers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_mappings" ADD CONSTRAINT "provider_mappings_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_mappings" ADD CONSTRAINT "provider_mappings_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_mappings" ADD CONSTRAINT "provider_mappings_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_mappings" ADD CONSTRAINT "provider_mappings_payment_providers_fk" FOREIGN KEY ("vendor_id","mode","provider_id") REFERENCES "public"."payment_providers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_mappings" ADD CONSTRAINT "provider_mappings_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_subscriptions" ADD CONSTRAINT "provider_subscriptions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_subscriptions" ADD CONSTRAINT "provider_subscriptions_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_subscriptions" ADD CONSTRAINT "provider_subscriptions_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_subscriptions" ADD CONSTRAINT "provider_subscriptions_payment_providers_fk" FOREIGN KEY ("vendor_id","mode","provider_id") REFERENCES "public"."payment_providers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_subscriptions" ADD CONSTRAINT "provider_subscriptions_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "artifact_downloads_license_window" ON "artifact_downloads" USING btree ("vendor_id","product_id","mode","license_id","created_at");--> statement-breakpoint
CREATE INDEX "artifact_downloads_created" ON "artifact_downloads" USING btree ("vendor_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_files_variant" ON "artifact_files" USING btree ("artifact_id","platform","reseller_scope");--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_files_storage_key" ON "artifact_files" USING btree ("vendor_id","storage","storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_release" ON "artifacts" USING btree ("vendor_id","product_id","mode","channel","slug","version");--> statement-breakpoint
CREATE INDEX "artifacts_listing" ON "artifacts" USING btree ("vendor_id","product_id","mode","channel","slug");--> statement-breakpoint
CREATE INDEX "payment_providers_vendor_mode" ON "payment_providers" USING btree ("vendor_id","mode","connected_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_events_provider_event" ON "provider_events" USING btree ("provider_id","event_id");--> statement-breakpoint
CREATE INDEX "provider_events_provider_received" ON "provider_events" USING btree ("provider_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_mappings_external_ref" ON "provider_mappings" USING btree ("provider_id","external_ref");--> statement-breakpoint
CREATE INDEX "provider_mappings_product" ON "provider_mappings" USING btree ("vendor_id","product_id","mode","provider_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_subscriptions_external" ON "provider_subscriptions" USING btree ("provider_id","external_subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_subscriptions_one_live_per_license" ON "provider_subscriptions" USING btree ("vendor_id","product_id","mode","license_id") WHERE "provider_subscriptions"."status" <> 'canceled';--> statement-breakpoint
CREATE INDEX "provider_subscriptions_provider" ON "provider_subscriptions" USING btree ("provider_id","status");--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_payment_providers_fk" FOREIGN KEY ("vendor_id","mode","provider_id") REFERENCES "public"."payment_providers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_payment_providers_fk" FOREIGN KEY ("vendor_id","mode","provider_id") REFERENCES "public"."payment_providers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;