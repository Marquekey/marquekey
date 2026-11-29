CREATE TABLE "activation_links" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"redeemed_at" timestamp with time zone,
	"activation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activation_links_code_hash_key" UNIQUE("code_hash"),
	CONSTRAINT "activation_links_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "activation_links_mode" CHECK ("activation_links"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "activation_links_created_by_kind_known" CHECK ("activation_links"."created_by_kind" in ('user', 'store_customer')),
	CONSTRAINT "activation_links_code_hash_format" CHECK ("activation_links"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "activation_links_expires_after_creation" CHECK ("activation_links"."expires_at" > "activation_links"."created_at"),
	CONSTRAINT "activation_links_redeemed_at_activation_id" CHECK (("activation_links"."redeemed_at" is null) = ("activation_links"."activation_id" is null))
);
--> statement-breakpoint
CREATE TABLE "brand_assets" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"brand_id" text NOT NULL,
	"kind" text NOT NULL,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"sha256" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_assets_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "brand_assets_brand_kind" UNIQUE("brand_id","kind"),
	CONSTRAINT "brand_assets_brand_sha256" UNIQUE("brand_id","sha256"),
	CONSTRAINT "brand_assets_kind_known" CHECK ("brand_assets"."kind" in ('logo_light', 'logo_dark', 'favicon', 'font_woff2')),
	CONSTRAINT "brand_assets_content_type_known" CHECK ("brand_assets"."content_type" in ('image/svg+xml', 'image/png', 'image/x-icon', 'font/woff2')),
	CONSTRAINT "brand_assets_sha256_format" CHECK ("brand_assets"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "brand_assets_size" CHECK ("brand_assets"."size" = octet_length("brand_assets"."bytes"))
);
--> statement-breakpoint
CREATE TABLE "brand_domains" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"brand_id" text NOT NULL,
	"reseller_id" text,
	"host" text NOT NULL,
	"purpose" text NOT NULL,
	"source" text NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_domains_host_key" UNIQUE("host"),
	CONSTRAINT "brand_domains_verification_token_key" UNIQUE("verification_token"),
	CONSTRAINT "brand_domains_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "brand_domains_brand_purpose" UNIQUE("brand_id","purpose"),
	CONSTRAINT "brand_domains_purpose_known" CHECK ("brand_domains"."purpose" in ('store', 'portal', 'email')),
	CONSTRAINT "brand_domains_source_known" CHECK ("brand_domains"."source" in ('dns', 'installer')),
	CONSTRAINT "brand_domains_status_known" CHECK ("brand_domains"."status" in ('pending', 'verified', 'failing', 'failed')),
	CONSTRAINT "brand_domains_host_format" CHECK ("brand_domains"."host" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
	CONSTRAINT "brand_domains_installer_verified" CHECK ("brand_domains"."source" <> 'installer' or "brand_domains"."verified_at" is not null),
	CONSTRAINT "brand_domains_verified_status" CHECK ("brand_domains"."status" not in ('verified', 'failing') or "brand_domains"."verified_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "brand_palette_tokens" (
	"vendor_id" text NOT NULL,
	"brand_id" text NOT NULL,
	"scheme" text NOT NULL,
	"token" text NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "brand_palette_tokens_pk" PRIMARY KEY("brand_id","scheme","token"),
	CONSTRAINT "brand_palette_tokens_scheme_known" CHECK ("brand_palette_tokens"."scheme" in ('light', 'dark'))
);
--> statement-breakpoint
CREATE TABLE "brands" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"reseller_id" text,
	"name" text NOT NULL,
	"colors" jsonb NOT NULL,
	"font" text,
	"radius" integer DEFAULT 8 NOT NULL,
	"support_email" text,
	"support_url" text,
	"terms_url" text,
	"privacy_url" text,
	"legal_name" text,
	"default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brands_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "brands_radius" CHECK ("brands"."radius" >= 0)
);
--> statement-breakpoint
CREATE TABLE "email_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text,
	"key" text NOT NULL,
	"locale" text NOT NULL,
	"subject" text NOT NULL,
	"body_md" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_templates_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "email_templates_scope_key_locale" UNIQUE NULLS NOT DISTINCT("vendor_id","product_id","key","locale"),
	CONSTRAINT "email_templates_key_format" CHECK ("email_templates"."key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "email_templates_locale_format" CHECK ("email_templates"."locale" ~ '^[a-z]{2,3}(-[A-Z]{2}|-[A-Z][a-z]{3})?$')
);
--> statement-breakpoint
CREATE TABLE "license_commercial" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"channel" text NOT NULL,
	"provider_id" text,
	"support_level_key" text NOT NULL,
	"price_amount" bigint,
	"currency" text NOT NULL,
	"interval" text,
	"support_amount" bigint DEFAULT 0 NOT NULL,
	"addons" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"store_plan_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "license_commercial_pk" PRIMARY KEY("vendor_id","product_id","mode","license_id"),
	CONSTRAINT "license_commercial_mode" CHECK ("license_commercial"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "license_commercial_channel_known" CHECK ("license_commercial"."channel" in ('sales', 'store', 'trial', 'provider')),
	CONSTRAINT "license_commercial_interval_known" CHECK ("license_commercial"."interval" in ('P1M', 'P3M', 'P6M', 'P1Y')),
	CONSTRAINT "license_commercial_currency_format" CHECK ("license_commercial"."currency" ~ '^[a-z]{3}$'),
	CONSTRAINT "license_commercial_support_level_key_format" CHECK ("license_commercial"."support_level_key" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "license_commercial_provider" CHECK (("license_commercial"."channel" = 'provider') = ("license_commercial"."provider_id" is not null)),
	CONSTRAINT "license_commercial_amounts" CHECK ("license_commercial"."support_amount" >= 0 and ("license_commercial"."price_amount" is null or "license_commercial"."price_amount" >= 0))
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kind" text NOT NULL,
	"store_customer_id" text,
	"customer_id" text NOT NULL,
	"license_id" text,
	"reseller_id" text,
	"provider_id" text,
	"external_purchase_ref" text,
	"store_plan_id" text,
	"terms" jsonb NOT NULL,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"mismatch_reason" text,
	"stripe_connection_id" text,
	"stripe_checkout_session_id" text,
	"stripe_payment_intent_id" text,
	"stripe_subscription_id" text,
	"effective_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "orders_stripe_checkout_session_id_key" UNIQUE("stripe_checkout_session_id"),
	CONSTRAINT "orders_mode" CHECK ("orders"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "orders_kind_known" CHECK ("orders"."kind" in ('subscription', 'change', 'perpetual', 'perpetual_extension', 'support', 'payment_link', 'reseller')),
	CONSTRAINT "orders_status_known" CHECK ("orders"."status" in ('pending', 'paid', 'expired', 'failed', 'mismatch', 'refunded')),
	CONSTRAINT "orders_currency_format" CHECK ("orders"."currency" ~ '^[a-z]{3}$'),
	CONSTRAINT "orders_amount" CHECK ("orders"."amount" >= 0),
	CONSTRAINT "orders_payment_source" CHECK (("orders"."provider_id" is null) = ("orders"."stripe_connection_id" is not null)),
	CONSTRAINT "orders_provider_id_external_purchase_ref" CHECK (("orders"."provider_id" is null) = ("orders"."external_purchase_ref" is null)),
	CONSTRAINT "orders_mismatch_reason" CHECK (("orders"."status" = 'mismatch') = ("orders"."mismatch_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "payment_links" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"token_hash" text NOT NULL,
	"customer_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"quote" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"order_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_links_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "payment_links_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "payment_links_mode" CHECK ("payment_links"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "payment_links_status_known" CHECK ("payment_links"."status" in ('open', 'paid', 'expired', 'canceled')),
	CONSTRAINT "payment_links_token_hash_format" CHECK ("payment_links"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "payment_links_expires_after_creation" CHECK ("payment_links"."expires_at" > "payment_links"."created_at"),
	CONSTRAINT "payment_links_paid_order" CHECK ("payment_links"."status" <> 'paid' or "payment_links"."order_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "portal_offline_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"store_customer_id" text NOT NULL,
	"offline_request_id" text NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_offline_uploads_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "portal_offline_uploads_mode" CHECK ("portal_offline_uploads"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "portal_offline_uploads_kind_known" CHECK ("portal_offline_uploads"."kind" in ('activation', 'refresh', 'deactivation'))
);
--> statement-breakpoint
CREATE TABLE "sales_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"company" text,
	"message" text,
	"plan_hint" text,
	"instance_jkt" text,
	"ip_truncated" text,
	"status" text DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_contacts_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "sales_contacts_mode" CHECK ("sales_contacts"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "sales_contacts_status_known" CHECK ("sales_contacts"."status" in ('new', 'handled'))
);
--> statement-breakpoint
CREATE TABLE "addons" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kind" text NOT NULL,
	"limit_key" text,
	"unit_monthly" bigint,
	"unit_once" bigint,
	"max_units" integer NOT NULL,
	"requires_feature" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "addons_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "addons_mode" CHECK ("addons"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "addons_kind_known" CHECK ("addons"."kind" in ('limit', 'instances', 'support')),
	CONSTRAINT "addons_limit_key" CHECK (("addons"."kind" = 'limit') = ("addons"."limit_key" is not null)),
	CONSTRAINT "addons_limit_key_format" CHECK ("addons"."limit_key" ~ '^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$'),
	CONSTRAINT "addons_requires_feature_format" CHECK ("addons"."requires_feature" ~ '^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$'),
	CONSTRAINT "addons_max_units" CHECK ("addons"."max_units" >= 1),
	CONSTRAINT "addons_amounts" CHECK (("addons"."unit_monthly" is null or "addons"."unit_monthly" >= 0) and ("addons"."unit_once" is null or "addons"."unit_once" >= 0))
);
--> statement-breakpoint
CREATE TABLE "plan_store_terms" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"plan_id" text NOT NULL,
	"allows_offline" boolean DEFAULT false NOT NULL,
	"offline_min_interval" text,
	"included_support_level" text,
	"perpetual_included_instances" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_store_terms_pk" PRIMARY KEY("vendor_id","product_id","mode","plan_id"),
	CONSTRAINT "plan_store_terms_mode" CHECK ("plan_store_terms"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "plan_store_terms_offline_min_interval_known" CHECK ("plan_store_terms"."offline_min_interval" in ('P1M', 'P3M', 'P6M', 'P1Y')),
	CONSTRAINT "plan_store_terms_included_support_level_format" CHECK ("plan_store_terms"."included_support_level" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "plan_store_terms_perpetual_included_instances" CHECK ("plan_store_terms"."perpetual_included_instances" is null or "plan_store_terms"."perpetual_included_instances" >= 1)
);
--> statement-breakpoint
CREATE TABLE "prices" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kind" text NOT NULL,
	"plan_id" text,
	"feature_key" text,
	"monthly_amount" bigint NOT NULL,
	"once_amount" bigint,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prices_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "prices_mode" CHECK ("prices"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "prices_kind_known" CHECK ("prices"."kind" in ('plan', 'feature')),
	CONSTRAINT "prices_plan_id" CHECK (("prices"."kind" = 'plan') = ("prices"."plan_id" is not null)),
	CONSTRAINT "prices_feature_key" CHECK (("prices"."kind" = 'feature') = ("prices"."feature_key" is not null)),
	CONSTRAINT "prices_amounts" CHECK ("prices"."monthly_amount" >= 0 and ("prices"."once_amount" is null or "prices"."once_amount" >= 0))
);
--> statement-breakpoint
CREATE TABLE "store_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"plan_id" text NOT NULL,
	"name_labels" jsonb NOT NULL,
	"description_labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"features" text[],
	"default_interval" text,
	"default_instances" integer DEFAULT 1 NOT NULL,
	"is_published" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"contact_sales_only" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_plans_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "store_plans_mode" CHECK ("store_plans"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "store_plans_default_interval_known" CHECK ("store_plans"."default_interval" in ('P1M', 'P3M', 'P6M', 'P1Y')),
	CONSTRAINT "store_plans_default_instances" CHECK ("store_plans"."default_instances" >= 1)
);
--> statement-breakpoint
CREATE TABLE "support_levels" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"key" text NOT NULL,
	"rank" integer NOT NULL,
	"labels" jsonb NOT NULL,
	"content" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"monthly_amount" bigint,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_levels_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "support_levels_mode" CHECK ("support_levels"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "support_levels_key_format" CHECK ("support_levels"."key" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "support_levels_rank" CHECK ("support_levels"."rank" >= 0),
	CONSTRAINT "support_levels_monthly_amount" CHECK ("support_levels"."monthly_amount" is null or "support_levels"."monthly_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "store_settings" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"store_enabled" boolean DEFAULT false NOT NULL,
	"checkout_enabled" boolean DEFAULT false NOT NULL,
	"trials_enabled" boolean DEFAULT false NOT NULL,
	"portal_enabled" boolean DEFAULT false NOT NULL,
	"portal_offline_enabled" boolean DEFAULT false NOT NULL,
	"portal_downloads_enabled" boolean DEFAULT false NOT NULL,
	"contact_sales_enabled" boolean DEFAULT false NOT NULL,
	"payment_links_enabled" boolean DEFAULT false NOT NULL,
	"pricing_models" text[] DEFAULT '{plans}'::text[] NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"intervals" jsonb DEFAULT '[{"interval":"P1M","discountPercent":0,"enabled":true},{"interval":"P1Y","discountPercent":20,"enabled":true}]'::jsonb NOT NULL,
	"all_features_monthly" bigint,
	"instances_max" integer,
	"renewal_margin_days" integer,
	"dunning_suspend_after_days" integer,
	"contact_sales" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"trial" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"deep_link_scheme" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_settings_pk" PRIMARY KEY("vendor_id","product_id","mode"),
	CONSTRAINT "store_settings_mode" CHECK ("store_settings"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "store_settings_pricing_models" CHECK ("store_settings"."pricing_models" <@ array['plans', 'calculator']::text[] and cardinality("store_settings"."pricing_models") between 1 and 2),
	CONSTRAINT "store_settings_currency_format" CHECK ("store_settings"."currency" ~ '^[a-z]{3}$'),
	CONSTRAINT "store_settings_deep_link_scheme_format" CHECK ("store_settings"."deep_link_scheme" ~ '^[a-z][a-z0-9+.-]{1,31}$'),
	CONSTRAINT "store_settings_all_features_monthly" CHECK ("store_settings"."all_features_monthly" is null or "store_settings"."all_features_monthly" >= 0),
	CONSTRAINT "store_settings_instances_max" CHECK ("store_settings"."instances_max" is null or "store_settings"."instances_max" >= 1),
	CONSTRAINT "store_settings_renewal_margin_days" CHECK ("store_settings"."renewal_margin_days" is null or "store_settings"."renewal_margin_days" >= 1),
	CONSTRAINT "store_settings_dunning_suspend_after_days" CHECK ("store_settings"."dunning_suspend_after_days" is null or "store_settings"."dunning_suspend_after_days" >= 1)
);
--> statement-breakpoint
CREATE TABLE "store_customers" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"email" text NOT NULL,
	"email_verified_at" timestamp with time zone,
	"name" text,
	"locale" text NOT NULL,
	"google_sub" text,
	"github_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "store_customers_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "store_customers_mode" CHECK ("store_customers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "store_customers_locale_format" CHECK ("store_customers"."locale" ~ '^[a-z]{2,3}(-[A-Z]{2}|-[A-Z][a-z]{3})?$')
);
--> statement-breakpoint
CREATE TABLE "store_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"store_customer_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_truncated" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_sessions_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "store_sessions_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "store_sessions_mode" CHECK ("store_sessions"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "store_sessions_token_hash_format" CHECK ("store_sessions"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "store_sessions_expires_after_creation" CHECK ("store_sessions"."expires_at" > "store_sessions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "store_social_providers" (
	"vendor_id" text NOT NULL,
	"provider" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_enc" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_social_providers_pk" PRIMARY KEY("vendor_id","provider"),
	CONSTRAINT "store_social_providers_provider_known" CHECK ("store_social_providers"."provider" in ('google', 'github')),
	CONSTRAINT "store_social_providers_client_secret_enc_format" CHECK ("store_social_providers"."client_secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "stripe_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"kind" text NOT NULL,
	"account_id" text NOT NULL,
	"secret_enc" text,
	"webhook_endpoint_id" text,
	"webhook_secret_enc" text,
	"livemode" boolean NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"connected_at" timestamp with time zone NOT NULL,
	"disconnected_at" timestamp with time zone,
	CONSTRAINT "stripe_connections_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "stripe_connections_mode" CHECK ("stripe_connections"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "stripe_connections_kind_known" CHECK ("stripe_connections"."kind" in ('api_key', 'connect')),
	CONSTRAINT "stripe_connections_status_known" CHECK ("stripe_connections"."status" in ('active', 'revoked', 'error', 'disconnected')),
	CONSTRAINT "stripe_connections_secret_enc_format" CHECK ("stripe_connections"."secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "stripe_connections_webhook_secret_enc_format" CHECK ("stripe_connections"."webhook_secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "stripe_connections_livemode" CHECK ("stripe_connections"."livemode" = ("stripe_connections"."mode" = 'live')),
	CONSTRAINT "stripe_connections_disconnected_at" CHECK (("stripe_connections"."status" = 'disconnected') = ("stripe_connections"."disconnected_at" is not null)),
	CONSTRAINT "stripe_connections_api_key_secrets" CHECK (("stripe_connections"."kind" = 'api_key' and "stripe_connections"."status" <> 'disconnected') = ("stripe_connections"."secret_enc" is not null and "stripe_connections"."webhook_secret_enc" is not null)),
	CONSTRAINT "stripe_connections_connect_secrets" CHECK ("stripe_connections"."kind" = 'api_key' or "stripe_connections"."secret_enc" is null)
);
--> statement-breakpoint
CREATE TABLE "stripe_customers" (
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"stripe_connection_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_customers_pk" PRIMARY KEY("vendor_id","mode","stripe_connection_id","customer_id"),
	CONSTRAINT "stripe_customers_connection_stripe_customer" UNIQUE("stripe_connection_id","stripe_customer_id"),
	CONSTRAINT "stripe_customers_mode" CHECK ("stripe_customers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$')
);
--> statement-breakpoint
CREATE TABLE "stripe_events" (
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"stripe_connection_id" text NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" text NOT NULL,
	CONSTRAINT "stripe_events_pk" PRIMARY KEY("stripe_connection_id","event_id"),
	CONSTRAINT "stripe_events_mode" CHECK ("stripe_events"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "stripe_events_result_known" CHECK ("stripe_events"."result" in ('applied', 'ignored', 'mismatch', 'routed'))
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text,
	"stripe_connection_id" text NOT NULL,
	"stripe_subscription_id" text NOT NULL,
	"kind" text NOT NULL,
	"reseller_id" text,
	"status" text NOT NULL,
	"current_period_start" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"default_payment_method" text,
	"last_payment_error" text,
	"last_payment_failed_at" timestamp with time zone,
	"meter_items" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "subscriptions_mode" CHECK ("subscriptions"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "subscriptions_kind_known" CHECK ("subscriptions"."kind" in ('license', 'support', 'reseller')),
	CONSTRAINT "subscriptions_status_known" CHECK ("subscriptions"."status" in ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused')),
	CONSTRAINT "subscriptions_license_by_kind" CHECK (("subscriptions"."kind" = 'reseller') = ("subscriptions"."license_id" is null)),
	CONSTRAINT "subscriptions_reseller_kind" CHECK ("subscriptions"."kind" <> 'reseller' or "subscriptions"."reseller_id" is not null),
	CONSTRAINT "subscriptions_period" CHECK ("subscriptions"."current_period_start" is null or "subscriptions"."current_period_end" is null or "subscriptions"."current_period_end" > "subscriptions"."current_period_start")
);
--> statement-breakpoint
CREATE TABLE "text_overrides" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text,
	"key" text NOT NULL,
	"locale" text NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "text_overrides_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "text_overrides_scope_key_locale" UNIQUE NULLS NOT DISTINCT("vendor_id","product_id","key","locale"),
	CONSTRAINT "text_overrides_key_format" CHECK ("text_overrides"."key" ~ '^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$'),
	CONSTRAINT "text_overrides_locale_format" CHECK ("text_overrides"."locale" ~ '^[a-z]{2,3}(-[A-Z]{2}|-[A-Z][a-z]{3})?$')
);
--> statement-breakpoint
CREATE TABLE "trial_abuse_signals" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kind" text NOT NULL,
	"value_hash" text NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "trial_abuse_signals_pk" PRIMARY KEY("vendor_id","product_id","mode","kind","value_hash","day"),
	CONSTRAINT "trial_abuse_signals_mode" CHECK ("trial_abuse_signals"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "trial_abuse_signals_kind_known" CHECK ("trial_abuse_signals"."kind" in ('ip')),
	CONSTRAINT "trial_abuse_signals_value_hash_format" CHECK ("trial_abuse_signals"."value_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "trial_abuse_signals_count" CHECK ("trial_abuse_signals"."count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "trial_claims" (
	"nonce_hash" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"trial_id" text NOT NULL,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trial_claims_mode" CHECK ("trial_claims"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "trial_claims_nonce_hash_format" CHECK ("trial_claims"."nonce_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "trials" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"store_customer_id" text NOT NULL,
	"source" text NOT NULL,
	"instance_jkt" text,
	"instance_public_key" text,
	"nonce_hash" text,
	"ends_at" timestamp with time zone NOT NULL,
	"self_extended_at" timestamp with time zone,
	"sales_extended_seconds" integer DEFAULT 0 NOT NULL,
	"converted_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trials_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "trials_license" UNIQUE("vendor_id","product_id","mode","license_id"),
	CONSTRAINT "trials_customer" UNIQUE("vendor_id","product_id","mode","customer_id"),
	CONSTRAINT "trials_store_customer" UNIQUE("vendor_id","product_id","mode","store_customer_id"),
	CONSTRAINT "trials_mode" CHECK ("trials"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "trials_source_known" CHECK ("trials"."source" in ('instance', 'store')),
	CONSTRAINT "trials_nonce_hash_format" CHECK ("trials"."nonce_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "trials_instance_source" CHECK (("trials"."source" = 'instance') = ("trials"."instance_jkt" is not null)),
	CONSTRAINT "trials_instance_jkt_instance_public_key" CHECK (("trials"."instance_jkt" is null) = ("trials"."instance_public_key" is null)),
	CONSTRAINT "trials_instance_jkt_nonce_hash" CHECK (("trials"."instance_jkt" is null) = ("trials"."nonce_hash" is null)),
	CONSTRAINT "trials_sales_extended_seconds" CHECK ("trials"."sales_extended_seconds" >= 0)
);
--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_activations_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id","activation_id") REFERENCES "public"."activations"("vendor_id","product_id","mode","license_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_assets" ADD CONSTRAINT "brand_assets_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_assets" ADD CONSTRAINT "brand_assets_brands_fk" FOREIGN KEY ("vendor_id","brand_id") REFERENCES "public"."brands"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_domains" ADD CONSTRAINT "brand_domains_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_domains" ADD CONSTRAINT "brand_domains_brands_fk" FOREIGN KEY ("vendor_id","brand_id") REFERENCES "public"."brands"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_domains" ADD CONSTRAINT "brand_domains_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_palette_tokens" ADD CONSTRAINT "brand_palette_tokens_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_palette_tokens" ADD CONSTRAINT "brand_palette_tokens_brands_fk" FOREIGN KEY ("vendor_id","brand_id") REFERENCES "public"."brands"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_store_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","store_plan_id") REFERENCES "public"."store_plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_store_customers_fk" FOREIGN KEY ("vendor_id","mode","store_customer_id") REFERENCES "public"."store_customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_store_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","store_plan_id") REFERENCES "public"."store_plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_contacts_fk" FOREIGN KEY ("vendor_id","mode","contact_id") REFERENCES "public"."contacts"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_orders_fk" FOREIGN KEY ("vendor_id","product_id","mode","order_id") REFERENCES "public"."orders"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_store_customers_fk" FOREIGN KEY ("vendor_id","mode","store_customer_id") REFERENCES "public"."store_customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_offline_requests_fk" FOREIGN KEY ("vendor_id","product_id","mode","offline_request_id") REFERENCES "public"."offline_requests"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_contacts" ADD CONSTRAINT "sales_contacts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_contacts" ADD CONSTRAINT "sales_contacts_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_contacts" ADD CONSTRAINT "sales_contacts_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addons" ADD CONSTRAINT "addons_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addons" ADD CONSTRAINT "addons_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addons" ADD CONSTRAINT "addons_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_store_terms" ADD CONSTRAINT "plan_store_terms_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_store_terms" ADD CONSTRAINT "plan_store_terms_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_store_terms" ADD CONSTRAINT "plan_store_terms_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_store_terms" ADD CONSTRAINT "plan_store_terms_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_product_features_fk" FOREIGN KEY ("vendor_id","product_id","feature_key") REFERENCES "public"."product_features"("vendor_id","product_id","key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_plans" ADD CONSTRAINT "store_plans_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_plans" ADD CONSTRAINT "store_plans_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_plans" ADD CONSTRAINT "store_plans_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_plans" ADD CONSTRAINT "store_plans_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_levels" ADD CONSTRAINT "support_levels_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_levels" ADD CONSTRAINT "support_levels_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_levels" ADD CONSTRAINT "support_levels_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_settings" ADD CONSTRAINT "store_settings_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_settings" ADD CONSTRAINT "store_settings_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_settings" ADD CONSTRAINT "store_settings_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_customers" ADD CONSTRAINT "store_customers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_sessions" ADD CONSTRAINT "store_sessions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_sessions" ADD CONSTRAINT "store_sessions_store_customers_fk" FOREIGN KEY ("vendor_id","mode","store_customer_id") REFERENCES "public"."store_customers"("vendor_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_social_providers" ADD CONSTRAINT "store_social_providers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_connections" ADD CONSTRAINT "stripe_connections_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_connections" ADD CONSTRAINT "stripe_connections_resellers_fk" FOREIGN KEY ("vendor_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_customers" ADD CONSTRAINT "stripe_customers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_customers" ADD CONSTRAINT "stripe_customers_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_customers" ADD CONSTRAINT "stripe_customers_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_events" ADD CONSTRAINT "stripe_events_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_events" ADD CONSTRAINT "stripe_events_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_overrides" ADD CONSTRAINT "text_overrides_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_overrides" ADD CONSTRAINT "text_overrides_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_abuse_signals" ADD CONSTRAINT "trial_abuse_signals_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_abuse_signals" ADD CONSTRAINT "trial_abuse_signals_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_abuse_signals" ADD CONSTRAINT "trial_abuse_signals_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_claims" ADD CONSTRAINT "trial_claims_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_claims" ADD CONSTRAINT "trial_claims_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_claims" ADD CONSTRAINT "trial_claims_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_claims" ADD CONSTRAINT "trial_claims_trials_fk" FOREIGN KEY ("vendor_id","product_id","mode","trial_id") REFERENCES "public"."trials"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_store_customers_fk" FOREIGN KEY ("vendor_id","mode","store_customer_id") REFERENCES "public"."store_customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activation_links_license" ON "activation_links" USING btree ("vendor_id","product_id","mode","license_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brands_one_default" ON "brands" USING btree ("vendor_id") WHERE "brands"."default" and "brands"."reseller_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_stripe_payment_intent_id" ON "orders" USING btree ("stripe_payment_intent_id") WHERE "orders"."stripe_payment_intent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_external_purchase" ON "orders" USING btree ("provider_id","external_purchase_ref") WHERE "orders"."provider_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_one_pending_per_license" ON "orders" USING btree ("vendor_id","product_id","mode","license_id") WHERE "orders"."status" = 'pending' and "orders"."license_id" is not null;--> statement-breakpoint
CREATE INDEX "orders_vendor_mode_customer" ON "orders" USING btree ("vendor_id","mode","customer_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_status_created" ON "orders" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "sales_contacts_vendor_status" ON "sales_contacts" USING btree ("vendor_id","mode","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "prices_live_plan" ON "prices" USING btree ("vendor_id","product_id","mode","plan_id") WHERE "prices"."kind" = 'plan' and "prices"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "prices_live_feature" ON "prices" USING btree ("vendor_id","product_id","mode","feature_key") WHERE "prices"."kind" = 'feature' and "prices"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "support_levels_live_key" ON "support_levels" USING btree ("vendor_id","product_id","mode","key") WHERE "support_levels"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "store_customers_email" ON "store_customers" USING btree ("vendor_id","mode",lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "store_customers_google_sub" ON "store_customers" USING btree ("vendor_id","mode","google_sub") WHERE "store_customers"."google_sub" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "store_customers_github_id" ON "store_customers" USING btree ("vendor_id","mode","github_id") WHERE "store_customers"."github_id" is not null;--> statement-breakpoint
CREATE INDEX "store_sessions_store_customer" ON "store_sessions" USING btree ("vendor_id","mode","store_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stripe_connections_test_account" ON "stripe_connections" USING btree ("vendor_id","account_id") WHERE not "stripe_connections"."livemode" and "stripe_connections"."status" = 'active' and "stripe_connections"."reseller_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_stripe_subscription_id" ON "subscriptions" USING btree ("stripe_subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_live_per_license" ON "subscriptions" USING btree ("license_id","kind") WHERE "subscriptions"."status" in ('active', 'past_due', 'trialing');--> statement-breakpoint
CREATE UNIQUE INDEX "trials_instance_jkt" ON "trials" USING btree ("vendor_id","product_id","mode","instance_jkt") WHERE "trials"."instance_jkt" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "trials_instance_public_key" ON "trials" USING btree ("vendor_id","product_id","mode","instance_public_key") WHERE "trials"."instance_public_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "trials_nonce_hash" ON "trials" USING btree ("nonce_hash") WHERE "trials"."nonce_hash" is not null;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;