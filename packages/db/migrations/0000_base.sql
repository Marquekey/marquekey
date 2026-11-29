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
CREATE TABLE "activations" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"instance_jkt" text NOT NULL,
	"instance_public_key" text NOT NULL,
	"epoch" bigint NOT NULL,
	"hostname" text,
	"labels" jsonb,
	"version" text,
	"status" text NOT NULL,
	"is_offline" boolean DEFAULT false NOT NULL,
	"document_jti" text,
	"document_kid" text,
	"document_terms_hash" text,
	"bundle" text,
	"document_expires_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"last_ip_truncated" text,
	"last_signature_at" timestamp with time zone,
	"last_request_at" timestamp with time zone,
	"takeovers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deactivated_at" timestamp with time zone,
	"slot_released_at" timestamp with time zone,
	CONSTRAINT "activations_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "activations_license_tk" UNIQUE("vendor_id","product_id","mode","license_id","id"),
	CONSTRAINT "activations_mode" CHECK ("activations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "activations_status_known" CHECK ("activations"."status" in ('active', 'deactivated')),
	CONSTRAINT "activations_document_terms_hash_format" CHECK ("activations"."document_terms_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "activations_instance_public_key_format" CHECK ("activations"."instance_public_key" ~ '^[A-Za-z0-9_-]+$' and char_length("activations"."instance_public_key") = 2646),
	CONSTRAINT "activations_epoch" CHECK ("activations"."epoch" >= 0),
	CONSTRAINT "activations_deactivated_shape" CHECK (("activations"."status" = 'deactivated') = ("activations"."deactivated_at" is not null)),
	CONSTRAINT "activations_slot_released" CHECK ("activations"."slot_released_at" is null or "activations"."status" = 'deactivated')
);
--> statement-breakpoint
CREATE TABLE "instance_challenges" (
	"instance_jkt" text NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "instance_challenges_pk" PRIMARY KEY("instance_jkt","kind","value"),
	CONSTRAINT "instance_challenges_kind_known" CHECK ("instance_challenges"."kind" in ('nonce', 'request'))
);
--> statement-breakpoint
CREATE TABLE "offline_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kind" text NOT NULL,
	"request_hash" text NOT NULL,
	"uploaded_by" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offline_requests_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "offline_requests_mode" CHECK ("offline_requests"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "offline_requests_kind_known" CHECK ("offline_requests"."kind" in ('activation', 'refresh', 'deactivation')),
	CONSTRAINT "offline_requests_request_hash_format" CHECK ("offline_requests"."request_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"reseller_product_id" text,
	"product_ids" text[],
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"key_prefix" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" text,
	"reseller_creator_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_key_hash_key" UNIQUE("key_hash"),
	CONSTRAINT "api_keys_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "api_keys_mode" CHECK ("api_keys"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "api_keys_key_hash_format" CHECK ("api_keys"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "api_keys_reseller_id_reseller_product_id" CHECK (("api_keys"."reseller_id" is null) = ("api_keys"."reseller_product_id" is null)),
	CONSTRAINT "api_keys_reseller_product_ids" CHECK ("api_keys"."reseller_id" is null or "api_keys"."product_ids" is not distinct from array["api_keys"."reseller_product_id"]),
	CONSTRAINT "api_keys_expires_after_creation" CHECK ("api_keys"."expires_at" > "api_keys"."created_at"),
	CONSTRAINT "api_keys_reseller_creator" CHECK ("api_keys"."reseller_id" is null or "api_keys"."created_by" is null),
	CONSTRAINT "api_keys_reseller_creator_scope" CHECK ("api_keys"."reseller_creator_id" is null or "api_keys"."reseller_id" is not null)
);
--> statement-breakpoint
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
	"purged_at" timestamp with time zone,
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
	"manifest_kid" text,
	"manifest_expires_at" timestamp with time zone,
	"manifest_renew_at" timestamp with time zone,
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
	CONSTRAINT "artifacts_slug_format" CHECK ("artifacts"."slug" ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
	CONSTRAINT "artifacts_channel_format" CHECK ("artifacts"."channel" ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
	CONSTRAINT "artifacts_version_format" CHECK ("artifacts"."version" ~ '^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$'),
	CONSTRAINT "artifacts_published_at" CHECK (("artifacts"."status" = 'draft') = ("artifacts"."published_at" is null)),
	CONSTRAINT "artifacts_yanked" CHECK (("artifacts"."status" = 'yanked') = ("artifacts"."yanked_at" is not null)),
	CONSTRAINT "artifacts_yank_reason" CHECK ("artifacts"."yank_reason" is null or "artifacts"."status" = 'yanked')
);
--> statement-breakpoint
CREATE TABLE "auth_policies" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"session_max_age_hours" integer,
	"session_idle_minutes" integer,
	"sso_required" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_policies_max_age" CHECK ("auth_policies"."session_max_age_hours" is null or "auth_policies"."session_max_age_hours" > 0),
	CONSTRAINT "auth_policies_idle" CHECK ("auth_policies"."session_idle_minutes" is null or "auth_policies"."session_idle_minutes" > 0)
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
	"grace_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_domains_verification_token_key" UNIQUE("verification_token"),
	CONSTRAINT "brand_domains_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "brand_domains_brand_purpose" UNIQUE("brand_id","purpose"),
	CONSTRAINT "brand_domains_purpose_known" CHECK ("brand_domains"."purpose" in ('store', 'portal', 'email')),
	CONSTRAINT "brand_domains_source_known" CHECK ("brand_domains"."source" in ('dns', 'installer')),
	CONSTRAINT "brand_domains_status_known" CHECK ("brand_domains"."status" in ('pending', 'verified', 'failing', 'failed')),
	CONSTRAINT "brand_domains_host_format" CHECK ("brand_domains"."host" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
	CONSTRAINT "brand_domains_installer_verified" CHECK ("brand_domains"."source" <> 'installer' or "brand_domains"."verified_at" is not null),
	CONSTRAINT "brand_domains_verified_status" CHECK ("brand_domains"."status" not in ('verified', 'failing') or "brand_domains"."verified_at" is not null),
	CONSTRAINT "brand_domains_grace" CHECK (("brand_domains"."status" = 'failing') = ("brand_domains"."grace_until" is not null))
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
CREATE TABLE "break_glass" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"level" text NOT NULL,
	"reason" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "break_glass_level_known" CHECK ("break_glass"."level" in ('read', 'admin')),
	CONSTRAINT "break_glass_expires_after_creation" CHECK ("break_glass"."expires_at" > "break_glass"."created_at")
);
--> statement-breakpoint
CREATE TABLE "product_features" (
	"id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"key" text NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sellable" boolean DEFAULT true NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "product_features_pk" PRIMARY KEY("vendor_id","product_id","key"),
	CONSTRAINT "product_features_id_key" UNIQUE("id"),
	CONSTRAINT "product_features_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "product_features_key_format" CHECK ("product_features"."key" ~ '^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$')
);
--> statement-breakpoint
CREATE TABLE "product_limits" (
	"id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"key" text NOT NULL,
	"feature_key" text,
	"unit" text,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "product_limits_pk" PRIMARY KEY("vendor_id","product_id","key"),
	CONSTRAINT "product_limits_id_key" UNIQUE("id"),
	CONSTRAINT "product_limits_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "product_limits_key_format" CHECK ("product_limits"."key" ~ '^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$')
);
--> statement-breakpoint
CREATE TABLE "product_metadata_schemas" (
	"id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"version" integer NOT NULL,
	"schema" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_metadata_schemas_pk" PRIMARY KEY("vendor_id","product_id","version"),
	CONSTRAINT "product_metadata_schemas_id_key" UNIQUE("id"),
	CONSTRAINT "product_metadata_schemas_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "product_metadata_schemas_version_positive" CHECK ("product_metadata_schemas"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "chat_integrations" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"provider" text NOT NULL,
	"name" text NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"url_enc" text NOT NULL,
	"url_host" text NOT NULL,
	"event_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"error_code" text,
	"error_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_integrations_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "chat_integrations_vendor_id_id" UNIQUE("vendor_id","id"),
	CONSTRAINT "chat_integrations_mode" CHECK ("chat_integrations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "chat_integrations_provider_known" CHECK ("chat_integrations"."provider" in ('slack', 'discord', 'teams')),
	CONSTRAINT "chat_integrations_url_enc_format" CHECK ("chat_integrations"."url_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "chat_integrations_name_length" CHECK (char_length("chat_integrations"."name") between 1 and 80),
	CONSTRAINT "chat_integrations_error_shape" CHECK (("chat_integrations"."error_code" is null) = ("chat_integrations"."error_at" is null))
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"chat_integration_id" text NOT NULL,
	"notification_event_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"locked_until" timestamp with time zone,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_messages_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "chat_messages_status_known" CHECK ("chat_messages"."status" in ('pending', 'sent', 'dead')),
	CONSTRAINT "chat_messages_sent_shape" CHECK (("chat_messages"."status" = 'sent') = ("chat_messages"."sent_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "cli_logins" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text DEFAULT 'login' NOT NULL,
	"vendor_id" text,
	"secret_hash" text,
	"cli_session_id" text,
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
	CONSTRAINT "cli_logins_kind_known" CHECK ("cli_logins"."kind" in ('login', 'reauth')),
	CONSTRAINT "cli_logins_kind_shape" CHECK (("cli_logins"."kind" = 'login') = ("cli_logins"."secret_hash" is not null and "cli_logins"."cli_session_id" is null)),
	CONSTRAINT "cli_logins_status_known" CHECK ("cli_logins"."status" in ('pending', 'approved', 'denied', 'redeemed')),
	CONSTRAINT "cli_logins_requested_mode_known" CHECK ("cli_logins"."requested_mode" in ('test', 'live')),
	CONSTRAINT "cli_logins_secret_hash_format" CHECK ("cli_logins"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "cli_logins_user_code_format" CHECK ("cli_logins"."user_code" ~ '^[BCDFGHJKLMNPQRSTVWXZ]{8}$'),
	CONSTRAINT "cli_logins_expires_after_creation" CHECK ("cli_logins"."expires_at" > "cli_logins"."created_at"),
	CONSTRAINT "cli_logins_approval" CHECK (("cli_logins"."status" in ('approved', 'redeemed')) = ("cli_logins"."vendor_id" is not null and "cli_logins"."approved_by" is not null and "cli_logins"."approved_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "platform_billing_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"stripe_secret_key_enc" text,
	"stripe_key_fingerprint" text,
	"stripe_key_last4" text,
	"livemode" boolean,
	"stripe_account_id" text,
	"webhook_endpoint_id" text,
	"webhook_secret_enc" text,
	"manual_webhook_secret_enc" text,
	"portal_configuration_id" text,
	"currency" text DEFAULT 'usd' NOT NULL,
	"webhook_last_error_at" timestamp with time zone,
	"webhook_last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "platform_billing_settings_single_row" CHECK ("platform_billing_settings"."id" = 1),
	CONSTRAINT "platform_billing_settings_stripe_secret_key_enc_format" CHECK ("platform_billing_settings"."stripe_secret_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "platform_billing_settings_webhook_secret_enc_format" CHECK ("platform_billing_settings"."webhook_secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "platform_billing_settings_manual_webhook_secret_enc_format" CHECK ("platform_billing_settings"."manual_webhook_secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "platform_stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_subscriptions" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"stripe_subscription_id" text,
	"status" text NOT NULL,
	"plan_id" text,
	"price_amount" integer,
	"price_interval" text,
	"current_period_start" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"past_due_since" timestamp with time zone,
	"last_payment_error" text,
	"stripe_read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_subscriptions_stripe_customer_id_key" UNIQUE("stripe_customer_id"),
	CONSTRAINT "vendor_subscriptions_stripe_subscription_id_key" UNIQUE("stripe_subscription_id"),
	CONSTRAINT "vendor_subscriptions_status_known" CHECK ("vendor_subscriptions"."status" in ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'unpaid', 'canceled', 'paused')),
	CONSTRAINT "vendor_subscriptions_price_interval_known" CHECK ("vendor_subscriptions"."price_interval" in ('month', 'year'))
);
--> statement-breakpoint
CREATE TABLE "data_exports" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"status" text NOT NULL,
	"scope" text NOT NULL,
	"object_key" text,
	"sha256" text,
	"key_enc" text,
	"claimed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_exports_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "data_exports_status_known" CHECK ("data_exports"."status" in ('pending', 'running', 'ready', 'failed', 'expired')),
	CONSTRAINT "data_exports_scope_known" CHECK ("data_exports"."scope" in ('test', 'live', 'both')),
	CONSTRAINT "data_exports_sha256_format" CHECK ("data_exports"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "data_exports_key_enc_format" CHECK ("data_exports"."key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "data_exports_key_while_pending" CHECK ("data_exports"."key_enc" is null or "data_exports"."status" in ('pending', 'running')),
	CONSTRAINT "data_exports_attempts" CHECK ("data_exports"."attempts" >= 0),
	CONSTRAINT "data_exports_ready_shape" CHECK ("data_exports"."status" <> 'ready' or ("data_exports"."object_key" is not null and "data_exports"."sha256" is not null))
);
--> statement-breakpoint
CREATE TABLE "data_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"source" text NOT NULL,
	"scope" text NOT NULL,
	"status" text NOT NULL,
	"report" jsonb,
	"mapping" jsonb,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_imports_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "data_imports_source_known" CHECK ("data_imports"."source" in ('csv', 'keygen', 'marquekey')),
	CONSTRAINT "data_imports_scope_known" CHECK ("data_imports"."scope" in ('test', 'live', 'both')),
	CONSTRAINT "data_imports_status_known" CHECK ("data_imports"."status" in ('validating', 'ready', 'applying', 'applied', 'failed', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "acme_issuances" (
	"registered_domain" text NOT NULL,
	"host" text NOT NULL,
	"directory_url" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "acme_issuances_pk" PRIMARY KEY("registered_domain","host","at"),
	CONSTRAINT "acme_issuances_host_format" CHECK ("acme_issuances"."host" ~ '^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
);
--> statement-breakpoint
CREATE TABLE "domain_certificates" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text,
	"host" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"issuer_ca" text,
	"not_after" timestamp with time zone,
	"cert_pem" text,
	"key_enc" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"renew_after" timestamp with time zone,
	"last_error" text,
	"retry_after" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "domain_certificates_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "domain_certificates_kind_known" CHECK ("domain_certificates"."kind" in ('store', 'portal', 'src', 'platform_wildcard')),
	CONSTRAINT "domain_certificates_status_known" CHECK ("domain_certificates"."status" in ('pending', 'active', 'failed', 'revoked')),
	CONSTRAINT "domain_certificates_host_format" CHECK ("domain_certificates"."host" ~ '^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
	CONSTRAINT "domain_certificates_key_enc_format" CHECK ("domain_certificates"."key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "domain_certificates_vendor" CHECK (("domain_certificates"."vendor_id" is null) = ("domain_certificates"."kind" = 'platform_wildcard')),
	CONSTRAINT "domain_certificates_active_shape" CHECK ("domain_certificates"."status" <> 'active' or ("domain_certificates"."cert_pem" is not null and "domain_certificates"."key_enc" is not null and "domain_certificates"."not_after" is not null)),
	CONSTRAINT "domain_certificates_attempts" CHECK ("domain_certificates"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cloud_plan_prices" (
	"plan_id" text NOT NULL,
	"interval" text NOT NULL,
	"currency" text NOT NULL,
	"amount" bigint NOT NULL,
	"stripe_product_id" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_plan_prices_pk" PRIMARY KEY("plan_id","interval","currency"),
	CONSTRAINT "cloud_plan_prices_interval_known" CHECK ("cloud_plan_prices"."interval" in ('month', 'year')),
	CONSTRAINT "cloud_plan_prices_currency_format" CHECK ("cloud_plan_prices"."currency" ~ '^[a-z]{3}$'),
	CONSTRAINT "cloud_plan_prices_amount_not_negative" CHECK ("cloud_plan_prices"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cloud_plan_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"max_active_licenses" integer NOT NULL,
	"max_products" integer NOT NULL,
	"max_users" integer NOT NULL,
	"max_domains" integer NOT NULL,
	"capabilities" text[] DEFAULT '{}'::text[] NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"quotas" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"powered_by" boolean DEFAULT true NOT NULL,
	"custom_domains" boolean DEFAULT false NOT NULL,
	"applies" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"announced_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_plan_versions_plan_effective_from" UNIQUE("plan_id","effective_from"),
	CONSTRAINT "cloud_plan_versions_applies_known" CHECK ("cloud_plan_versions"."applies" in ('immediate', 'next_period')),
	CONSTRAINT "cloud_plan_versions_limits_not_negative" CHECK ("cloud_plan_versions"."max_active_licenses" >= 0 and "cloud_plan_versions"."max_products" >= 0 and "cloud_plan_versions"."max_users" >= 0 and "cloud_plan_versions"."max_domains" >= 0),
	CONSTRAINT "cloud_plan_versions_limits_object" CHECK (jsonb_typeof("cloud_plan_versions"."limits") = 'object'),
	CONSTRAINT "cloud_plan_versions_quotas_object" CHECK (jsonb_typeof("cloud_plan_versions"."quotas") = 'object')
);
--> statement-breakpoint
CREATE TABLE "cloud_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"public" boolean DEFAULT false NOT NULL,
	"self_service" boolean DEFAULT false NOT NULL,
	"support_level" text NOT NULL,
	"sla" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_plans_key_key" UNIQUE("key"),
	CONSTRAINT "cloud_plans_kind_known" CHECK ("cloud_plans"."kind" in ('standard', 'custom', 'internal')),
	CONSTRAINT "cloud_plans_support_level_known" CHECK ("cloud_plans"."support_level" in ('community', 'email_72h', 'email_24h', 'contract')),
	CONSTRAINT "cloud_plans_sla_known" CHECK ("cloud_plans"."sla" in ('none', '99_9', 'contract')),
	CONSTRAINT "cloud_plans_key_format" CHECK ("cloud_plans"."key" ~ '^[a-z0-9]([a-z0-9_-]{0,38}[a-z0-9])?$'),
	CONSTRAINT "cloud_plans_public_standard" CHECK (not "cloud_plans"."public" or "cloud_plans"."kind" = 'standard')
);
--> statement-breakpoint
CREATE TABLE "vendor_plan_changes" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"from_plan_id" text,
	"to_plan_id" text NOT NULL,
	"reason" text NOT NULL,
	"actor" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_plan_changes_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "vendor_plan_changes_reason_known" CHECK ("vendor_plan_changes"."reason" in ('checkout', 'upgrade', 'downgrade', 'dunning', 'operator', 'plan_edited'))
);
--> statement-breakpoint
CREATE TABLE "vendor_plans" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"assigned_by" text NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	"over_limit_since" timestamp with time zone,
	CONSTRAINT "vendor_plans_assigned_by_known" CHECK ("vendor_plans"."assigned_by" in ('signup', 'stripe', 'operator', 'system'))
);
--> statement-breakpoint
CREATE TABLE "active_license_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_id" text NOT NULL,
	"day" date NOT NULL,
	"product_id" text,
	"active_licenses" integer NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "active_license_snapshots_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "active_license_snapshots_vendor_day_product" UNIQUE NULLS NOT DISTINCT("vendor_id","day","product_id"),
	CONSTRAINT "active_license_snapshots_not_negative" CHECK ("active_license_snapshots"."active_licenses" >= 0)
);
--> statement-breakpoint
CREATE TABLE "operator_cost_snapshots" (
	"day" date NOT NULL,
	"component" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"units" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "operator_cost_snapshots_pk" PRIMARY KEY("day","component"),
	CONSTRAINT "operator_cost_snapshots_component_known" CHECK ("operator_cost_snapshots"."component" in ('postgres', 'compute', 'egress', 'email', 'stripe_fees', 'tls', 'other')),
	CONSTRAINT "operator_cost_snapshots_amount_not_negative" CHECK ("operator_cost_snapshots"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "support_access_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"operator_user_id" text NOT NULL,
	"reason" text NOT NULL,
	"duration_hours" integer NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_access_grants_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "support_access_grants_duration" CHECK ("support_access_grants"."duration_hours" > 0),
	CONSTRAINT "support_access_grants_approval" CHECK (("support_access_grants"."approved_by" is null) = ("support_access_grants"."approved_at" is null))
);
--> statement-breakpoint
CREATE TABLE "vendor_suspensions" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"block_instances" boolean DEFAULT false NOT NULL,
	"suspended_by" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_suspensions_reason_known" CHECK ("vendor_suspensions"."reason" in ('abuse', 'legal')),
	CONSTRAINT "vendor_suspensions_block_instances_legal" CHECK (not "vendor_suspensions"."block_instances" or "vendor_suspensions"."reason" = 'legal')
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"customer_id" text NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"locale" text NOT NULL,
	"portal_role" text DEFAULT 'viewer' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contacts_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "contacts_mode" CHECK ("contacts"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "contacts_portal_role_known" CHECK ("contacts"."portal_role" in ('viewer', 'manager')),
	CONSTRAINT "contacts_locale_format" CHECK ("contacts"."locale" ~ '^[a-z]{2,3}(-[A-Z]{2}|-[A-Z][a-z]{3})?$')
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"reseller_product_id" text,
	"reseller_scope" text GENERATED ALWAYS AS (coalesce("reseller_id", '')) STORED NOT NULL,
	"name" text NOT NULL,
	"external_ref" text,
	"notes" text,
	"api_key_id" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "customers_vendor_mode_scope_tk" UNIQUE("vendor_id","mode","reseller_scope","id"),
	CONSTRAINT "customers_mode" CHECK ("customers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "customers_reseller_id_reseller_product_id" CHECK (("customers"."reseller_id" is null) = ("customers"."reseller_product_id" is null))
);
--> statement-breakpoint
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
CREATE TABLE "domains" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"hostname" text NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "domains_verification_token_key" UNIQUE("verification_token"),
	CONSTRAINT "domains_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "domains_vendor_id_hostname" UNIQUE("vendor_id","hostname"),
	CONSTRAINT "domains_hostname_format" CHECK ("domains"."hostname" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
);
--> statement-breakpoint
CREATE TABLE "email_senders" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"from_address" text NOT NULL,
	"from_name" text,
	"host" text,
	"port" integer,
	"security" text,
	"username" text,
	"password_enc" text,
	"dkim_selector" text,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_senders_security_known" CHECK ("email_senders"."security" in ('tls', 'starttls', 'none')),
	CONSTRAINT "email_senders_password_enc_format" CHECK ("email_senders"."password_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "email_senders_smtp_shape" CHECK (("email_senders"."host" is null) = ("email_senders"."port" is null) and ("email_senders"."host" is null) = ("email_senders"."security" is null)),
	CONSTRAINT "email_senders_credential_shape" CHECK ("email_senders"."username" is not null or "email_senders"."password_enc" is null)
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
CREATE TABLE "email_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text,
	"mode" text,
	"payload_enc" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"counts_toward_quota" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "email_outbox_mode" CHECK ("email_outbox"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "email_outbox_payload_enc_format" CHECK ("email_outbox"."payload_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "email_outbox_status_known" CHECK ("email_outbox"."status" in ('pending', 'held_quota', 'sent', 'failed', 'suppressed_test')),
	CONSTRAINT "email_outbox_vendor_id_mode" CHECK (("email_outbox"."vendor_id" is null) = ("email_outbox"."mode" is null)),
	CONSTRAINT "email_outbox_sent_shape" CHECK (("email_outbox"."status" = 'sent') = ("email_outbox"."sent_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text,
	"mode" text,
	"at" timestamp with time zone NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"license_id" text,
	"customer_id" text,
	"reseller_id" text,
	"request_id" text,
	"ip_truncated" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "events_pk" PRIMARY KEY("id","at"),
	CONSTRAINT "events_mode" CHECK ("events"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "events_product_mode" CHECK ("events"."product_id" is null or "events"."mode" is not null),
	CONSTRAINT "events_actor_type_known" CHECK ("events"."actor_type" in ('user', 'api_key', 'instance', 'system', 'store_customer', 'operator')),
	CONSTRAINT "events_actor_id" CHECK (("events"."actor_type" = 'system') = ("events"."actor_id" is null)),
	CONSTRAINT "events_action_format" CHECK ("events"."action" ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$')
) PARTITION BY RANGE ("at");
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"credential" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response" text,
	"status_code" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("vendor_id","mode","credential","key"),
	CONSTRAINT "idempotency_keys_mode" CHECK ("idempotency_keys"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "idempotency_keys_request_hash_format" CHECK ("idempotency_keys"."request_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "idempotency_keys_response_format" CHECK ("idempotency_keys"."response" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "idempotency_keys_response_status_code" CHECK (("idempotency_keys"."response" is null) = ("idempotency_keys"."status_code" is null)),
	CONSTRAINT "idempotency_keys_status_code_range" CHECK ("idempotency_keys"."status_code" between 200 and 299)
);
--> statement-breakpoint
CREATE TABLE "instance_backup_copies" (
	"instance_backup_id" text NOT NULL,
	"storage_destination_id" text NOT NULL,
	"prefix" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"failure_code" text,
	"failure_message" text,
	"finished_at" timestamp with time zone,
	CONSTRAINT "instance_backup_copies_pk" PRIMARY KEY("instance_backup_id","storage_destination_id"),
	CONSTRAINT "instance_backup_copies_status_known" CHECK ("instance_backup_copies"."status" in ('pending', 'running', 'ok', 'failed', 'canceled', 'deleted'))
);
--> statement-breakpoint
CREATE TABLE "instance_backup_destinations" (
	"storage_destination_id" text PRIMARY KEY NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "instance_backup_destinations_position" UNIQUE("position"),
	CONSTRAINT "instance_backup_destinations_position_positive" CHECK ("instance_backup_destinations"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "instance_backups" (
	"id" text PRIMARY KEY NOT NULL,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"warning" text,
	"instance_recovery_key_id" text NOT NULL,
	"epoch" text NOT NULL,
	"version" text NOT NULL,
	"postgres_bytes" bigint,
	"size_bytes" bigint,
	"manifest_sha256" text,
	"has_local_copy" boolean DEFAULT false NOT NULL,
	"verification" text DEFAULT 'not_run' NOT NULL,
	"verification_message" text,
	"delete_after" timestamp with time zone,
	"failure_code" text,
	"failure_message" text,
	"requested_by" text,
	"queued_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "instance_backups_ok_shape" CHECK ("instance_backups"."status" <> 'ok' or ("instance_backups"."size_bytes" is not null and "instance_backups"."manifest_sha256" is not null)),
	CONSTRAINT "instance_backups_trigger_known" CHECK ("instance_backups"."trigger" in ('schedule', 'manual', 'catch_up')),
	CONSTRAINT "instance_backups_status_known" CHECK ("instance_backups"."status" in ('queued', 'running', 'ok', 'failed', 'canceled', 'expired')),
	CONSTRAINT "instance_backups_warning_known" CHECK ("instance_backups"."warning" in ('no_external_destination')),
	CONSTRAINT "instance_backups_verification_known" CHECK ("instance_backups"."verification" in ('not_run', 'passed', 'failed', 'skipped_disk'))
);
--> statement-breakpoint
CREATE TABLE "instance_recovery_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"recipient" text NOT NULL,
	"status" text NOT NULL,
	"manifest_key_enc" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_recovery_keys_recipient_key" UNIQUE("recipient"),
	CONSTRAINT "instance_recovery_keys_status_known" CHECK ("instance_recovery_keys"."status" in ('active', 'retired')),
	CONSTRAINT "instance_recovery_keys_recipient_format" CHECK ("instance_recovery_keys"."recipient" ~ '^age1pq1[02-9ac-hj-np-z]+$' and char_length("instance_recovery_keys"."recipient") = 1959),
	CONSTRAINT "instance_recovery_keys_manifest_key_enc_format" CHECK ("instance_recovery_keys"."manifest_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "instance_restores" (
	"id" text PRIMARY KEY NOT NULL,
	"backup_id" text NOT NULL,
	"backup_created_at" timestamp with time zone NOT NULL,
	"restored_at" timestamp with time zone NOT NULL,
	"announced_at" timestamp with time zone,
	"trust_reviewed_at" timestamp with time zone,
	"trust_reviewed_by" text,
	CONSTRAINT "instance_restores_reviewed_shape" CHECK (("instance_restores"."trust_reviewed_at" is null) = ("instance_restores"."trust_reviewed_by" is null)),
	CONSTRAINT "instance_restores_backup_before_restore" CHECK ("instance_restores"."backup_created_at" <= "instance_restores"."restored_at")
);
--> statement-breakpoint
CREATE TABLE "instance_update_state" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"checked_at" timestamp with time zone,
	"available" jsonb,
	"highest_verified" text,
	"failed_checks" integer DEFAULT 0 NOT NULL,
	"host_unit" jsonb,
	CONSTRAINT "instance_update_state_single_row" CHECK ("instance_update_state"."id")
);
--> statement-breakpoint
CREATE TABLE "instance_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"from_version" text NOT NULL,
	"to_version" text NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"step" text,
	"requested_by" text,
	"console_key" text,
	"failure_code" text,
	"failure_message" text,
	"warnings" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"status_updated_at" timestamp with time zone,
	CONSTRAINT "instance_updates_source_known" CHECK ("instance_updates"."source" in ('panel', 'console', 'rollback')),
	CONSTRAINT "instance_updates_status_known" CHECK ("instance_updates"."status" in ('pending', 'running', 'succeeded', 'rolled_back', 'failed')),
	CONSTRAINT "instance_updates_step_known" CHECK ("instance_updates"."step" in ('pulling', 'backing_up', 'migrating', 'started', 'rolling_back')),
	CONSTRAINT "instance_updates_failure_code_known" CHECK ("instance_updates"."failure_code" in ('request_write_failed', 'request_invalid', 'version_unavailable', 'installer_unsigned', 'version_not_newer', 'below_minimum_version', 'postgres_major_changed', 'panel_not_allowed', 'not_enough_space', 'pull_failed', 'image_unsigned', 'backup_failed', 'migration_failed', 'rollback_failed', 'interrupted', 'superseded', 'host_unreachable')),
	CONSTRAINT "instance_updates_warnings_known" CHECK ("instance_updates"."warnings" <@ array['offsite_backup_failed', 'post_steps_failed']::text[]),
	CONSTRAINT "instance_updates_failure_message_length" CHECK (char_length("instance_updates"."failure_message") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "instance_kek" (
	"version" integer PRIMARY KEY NOT NULL,
	"wrapped_dek" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_kek_wrapped_dek_format" CHECK ("instance_kek"."wrapped_dek" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "instance_kek_status_known" CHECK ("instance_kek"."status" in ('active', 'retiring', 'lost', 'destroyed')),
	CONSTRAINT "instance_kek_version_positive" CHECK ("instance_kek"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "instance_license" (
	"id" text PRIMARY KEY DEFAULT 'instance' NOT NULL,
	"bundle" text,
	"state" text NOT NULL,
	"storage_enc" text,
	"storage_version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_license_single_row" CHECK ("instance_license"."id" = 'instance'),
	CONSTRAINT "instance_license_state_known" CHECK ("instance_license"."state" in ('poc', 'valid', 'grace', 'expired', 'unlicensed')),
	CONSTRAINT "instance_license_storage_enc_format" CHECK ("instance_license"."storage_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "instance_secrets" (
	"name" text PRIMARY KEY NOT NULL,
	"value_enc" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_secrets_value_enc_format" CHECK ("instance_secrets"."value_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"reseller_id" text,
	"mode" text,
	"reseller_role" text,
	"token_hash" text NOT NULL,
	"invited_by" text,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "invitations_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "invitations_mode" CHECK ("invitations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "invitations_role_known" CHECK ("invitations"."role" in ('owner', 'admin', 'developer', 'sales', 'support', 'viewer', 'none')),
	CONSTRAINT "invitations_reseller_role" CHECK (("invitations"."reseller_id" is null) = ("invitations"."reseller_role" is null)),
	CONSTRAINT "invitations_reseller_mode" CHECK (("invitations"."reseller_id" is null) = ("invitations"."mode" is null)),
	CONSTRAINT "invitations_token_hash_format" CHECK ("invitations"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "invitations_accepted_or_revoked" CHECK ("invitations"."accepted_at" is null or "invitations"."revoked_at" is null)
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
CREATE TABLE "license_bulk_operations" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"status" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"selection" jsonb NOT NULL,
	"action" jsonb NOT NULL,
	"selection_digest" text NOT NULL,
	"license_ids" text[] NOT NULL,
	"preview" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"processed" integer DEFAULT 0 NOT NULL,
	"changed" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "license_bulk_operations_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "license_bulk_operations_mode" CHECK ("license_bulk_operations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "license_bulk_operations_status_known" CHECK ("license_bulk_operations"."status" in ('previewed', 'pending', 'running', 'completed')),
	CONSTRAINT "license_bulk_operations_actor_type_known" CHECK ("license_bulk_operations"."actor_type" in ('user', 'api_key')),
	CONSTRAINT "license_bulk_operations_selection_digest_format" CHECK ("license_bulk_operations"."selection_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "license_bulk_operations_counts" CHECK ("license_bulk_operations"."processed" >= 0 and "license_bulk_operations"."changed" >= 0 and "license_bulk_operations"."unchanged" >= 0)
);
--> statement-breakpoint
CREATE TABLE "license_documents" (
	"jti" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"activation_id" text,
	"kid" text NOT NULL,
	"terms_hash" text NOT NULL,
	"req" text,
	"src_host" text,
	"iat" timestamp with time zone NOT NULL,
	"exp" timestamp with time zone NOT NULL,
	CONSTRAINT "license_documents_mode" CHECK ("license_documents"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "license_documents_terms_hash_format" CHECK ("license_documents"."terms_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "license_documents_window" CHECK ("license_documents"."exp" > "license_documents"."iat")
);
--> statement-breakpoint
CREATE TABLE "license_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"key_hash" text NOT NULL,
	"key_prefix" text NOT NULL,
	"status" text DEFAULT 'current' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "license_keys_key_hash_key" UNIQUE("key_hash"),
	CONSTRAINT "license_keys_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "license_keys_mode" CHECK ("license_keys"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "license_keys_status_known" CHECK ("license_keys"."status" in ('current', 'rotated')),
	CONSTRAINT "license_keys_key_hash_format" CHECK ("license_keys"."key_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "license_overrides" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"features_add" text[] DEFAULT '{}'::text[] NOT NULL,
	"features_remove" text[] DEFAULT '{}'::text[] NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"max_activations" integer,
	"document_seconds" integer,
	"grace_seconds" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "license_overrides_pk" PRIMARY KEY("vendor_id","product_id","mode","license_id"),
	CONSTRAINT "license_overrides_mode" CHECK ("license_overrides"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "license_overrides_max_activations" CHECK ("license_overrides"."max_activations" is null or "license_overrides"."max_activations" >= 1),
	CONSTRAINT "license_overrides_document_seconds" CHECK ("license_overrides"."document_seconds" is null or "license_overrides"."document_seconds" > 0),
	CONSTRAINT "license_overrides_grace_seconds" CHECK ("license_overrides"."grace_seconds" is null or "license_overrides"."grace_seconds" >= 0)
);
--> statement-breakpoint
CREATE TABLE "licenses" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"reseller_scope" text GENERATED ALWAYS AS (coalesce("reseller_id", '')) STORED NOT NULL,
	"customer_id" text NOT NULL,
	"plan_id" text NOT NULL,
	"status" text NOT NULL,
	"suspension_reason" text,
	"term" text NOT NULL,
	"contract_ends_at" timestamp with time zone,
	"paid_through_at" timestamp with time zone,
	"scheduled_max_activations" integer,
	"revision" integer DEFAULT 1 NOT NULL,
	"over_limit" jsonb,
	"over_limit_since" timestamp with time zone,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "licenses_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "licenses_mode" CHECK ("licenses"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "licenses_status_known" CHECK ("licenses"."status" in ('active', 'suspended', 'revoked')),
	CONSTRAINT "licenses_suspension_reason_known" CHECK ("licenses"."suspension_reason" in ('manual', 'dispute', 'dunning', 'refund')),
	CONSTRAINT "licenses_term_known" CHECK ("licenses"."term" in ('fixed', 'subscription', 'perpetual', 'trial')),
	CONSTRAINT "licenses_suspension_reason" CHECK (("licenses"."status" = 'suspended') = ("licenses"."suspension_reason" is not null)),
	CONSTRAINT "licenses_contract_end_by_term" CHECK (("licenses"."contract_ends_at" is null) = ("licenses"."term" = 'perpetual')),
	CONSTRAINT "licenses_paid_through_subscription" CHECK ("licenses"."paid_through_at" is null or "licenses"."term" = 'subscription'),
	CONSTRAINT "licenses_scheduled_max_activations" CHECK ("licenses"."scheduled_max_activations" is null or "licenses"."scheduled_max_activations" >= 1),
	CONSTRAINT "licenses_revision" CHECK ("licenses"."revision" >= 1),
	CONSTRAINT "licenses_over_limit_over_limit_since" CHECK (("licenses"."over_limit" is null) = ("licenses"."over_limit_since" is null))
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"is_vendor_creator" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_pk" PRIMARY KEY("vendor_id","user_id"),
	CONSTRAINT "memberships_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "memberships_role_known" CHECK ("memberships"."role" in ('owner', 'admin', 'developer', 'sales', 'support', 'viewer', 'none'))
);
--> statement-breakpoint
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
CREATE TABLE "notification_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"notification_event_id" text NOT NULL,
	"user_id" text NOT NULL,
	"reseller_id" text,
	"vendor_member" text GENERATED ALWAYS AS (case when "reseller_id" is null then "user_id" end) STORED,
	"status" text NOT NULL,
	"send_after" timestamp with time zone NOT NULL,
	"skip_reason" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_deliveries_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "notification_deliveries_one_recipient" CHECK (("notification_deliveries"."reseller_id" is null) = ("notification_deliveries"."vendor_member" is not null)),
	CONSTRAINT "notification_deliveries_status_known" CHECK ("notification_deliveries"."status" in ('pending', 'sent', 'skipped')),
	CONSTRAINT "notification_deliveries_sent_shape" CHECK (("notification_deliveries"."status" = 'sent') = ("notification_deliveries"."sent_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "notification_events" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text,
	"reseller_id" text,
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_ref" text NOT NULL,
	"subject_name" text NOT NULL,
	"group_key" text,
	"dedupe_key" text NOT NULL,
	"data" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"fanned_out_at" timestamp with time zone,
	"fanout_attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "notification_events_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "notification_events_vendor_id_id" UNIQUE("vendor_id","id"),
	CONSTRAINT "notification_events_mode" CHECK ("notification_events"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "notification_events_severity_known" CHECK ("notification_events"."severity" in ('info', 'warning', 'critical'))
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"user_id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"reseller_id" text,
	"reseller_scope" text GENERATED ALWAYS AS (coalesce("reseller_id", '')) STORED NOT NULL,
	"vendor_member" text GENERATED ALWAYS AS (case when "reseller_id" is null then "user_id" end) STORED,
	"event_type" text NOT NULL,
	"in_app" boolean NOT NULL,
	"email" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_pk" PRIMARY KEY("user_id","vendor_id","reseller_scope","event_type"),
	CONSTRAINT "notification_preferences_one_recipient" CHECK (("notification_preferences"."reseller_id" is null) = ("notification_preferences"."vendor_member" is not null))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"user_id" text NOT NULL,
	"reseller_id" text,
	"vendor_member" text GENERATED ALWAYS AS (case when "reseller_id" is null then "user_id" end) STORED,
	"notification_event_id" text NOT NULL,
	"read_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "notifications_one_recipient" CHECK (("notifications"."reseller_id" is null) = ("notifications"."vendor_member" is not null))
);
--> statement-breakpoint
CREATE TABLE "first_verify_metrics" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"source" text NOT NULL,
	"origin_at" timestamp with time zone NOT NULL,
	"wizard_completed_at" timestamp with time zone,
	"test_license_created_at" timestamp with time zone,
	"first_activation_at" timestamp with time zone,
	"first_test_checkout_at" timestamp with time zone,
	"elapsed_seconds" integer,
	CONSTRAINT "first_verify_metrics_pk" PRIMARY KEY("vendor_id","product_id"),
	CONSTRAINT "first_verify_metrics_source_known" CHECK ("first_verify_metrics"."source" in ('cloud', 'selfhosted')),
	CONSTRAINT "first_verify_metrics_elapsed_with_activation" CHECK (("first_verify_metrics"."first_activation_at" is null) = ("first_verify_metrics"."elapsed_seconds" is null)),
	CONSTRAINT "first_verify_metrics_elapsed_not_negative" CHECK ("first_verify_metrics"."elapsed_seconds" is null or "first_verify_metrics"."elapsed_seconds" >= 0)
);
--> statement-breakpoint
CREATE TABLE "onboarding_progress" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text,
	"user_id" text NOT NULL,
	"step" text DEFAULT 'product' NOT NULL,
	"skipped" text[] DEFAULT '{}'::text[] NOT NULL,
	"template" text,
	"test_license_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "onboarding_progress_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "onboarding_progress_vendor_product" UNIQUE NULLS NOT DISTINCT("vendor_id","product_id"),
	CONSTRAINT "onboarding_progress_step_known" CHECK ("onboarding_progress"."step" in ('product', 'catalog', 'plans', 'sales', 'payments', 'done')),
	CONSTRAINT "onboarding_progress_product_after_first_step" CHECK ("onboarding_progress"."step" = 'product' or "onboarding_progress"."product_id" is not null),
	CONSTRAINT "onboarding_progress_completed_when_done" CHECK (("onboarding_progress"."step" = 'done') = ("onboarding_progress"."completed_at" is not null))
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
	"sold_reseller_id" text,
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
	CONSTRAINT "orders_external_purchase_ref_provider" CHECK ("orders"."external_purchase_ref" is null or "orders"."provider_id" is not null),
	CONSTRAINT "orders_mismatch_reason" CHECK (("orders"."status" = 'mismatch') = ("orders"."mismatch_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "passkeys" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"user_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"counter" bigint NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"aaguid" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "passkeys_credential_id_key" UNIQUE("credential_id")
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
CREATE TABLE "plan_entitlements" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"plan_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"value" bigint,
	CONSTRAINT "plan_entitlements_pk" PRIMARY KEY("vendor_id","product_id","mode","plan_id","kind","key"),
	CONSTRAINT "plan_entitlements_mode" CHECK ("plan_entitlements"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "plan_entitlements_kind_known" CHECK ("plan_entitlements"."kind" in ('feature', 'limit', 'wildcard')),
	CONSTRAINT "plan_entitlements_limit_value" CHECK (("plan_entitlements"."kind" = 'limit') = ("plan_entitlements"."value" is not null)),
	CONSTRAINT "plan_entitlements_wildcard_key" CHECK (("plan_entitlements"."kind" = 'wildcard') = ("plan_entitlements"."key" = '*'))
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"reseller_scope" text GENERATED ALWAYS AS (coalesce("reseller_id", '')) STORED NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"kind" text DEFAULT 'license' NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"sellable" boolean DEFAULT true NOT NULL,
	"licensing_model" text DEFAULT 'node_locked' NOT NULL,
	"max_activations" integer NOT NULL,
	"document_seconds" integer NOT NULL,
	"offline_document_seconds" integer,
	"grace_seconds" integer NOT NULL,
	"holds_place_until_expiry" boolean DEFAULT true NOT NULL,
	"term_default" text DEFAULT 'fixed' NOT NULL,
	"metadata" jsonb,
	"msv" integer,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plans_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "plans_vendor_product_mode_scope_tk" UNIQUE("vendor_id","product_id","mode","reseller_scope","id"),
	CONSTRAINT "plans_vendor_product_mode_scope_slug" UNIQUE("vendor_id","product_id","mode","reseller_scope","slug"),
	CONSTRAINT "plans_mode" CHECK ("plans"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "plans_kind_known" CHECK ("plans"."kind" in ('license', 'reseller')),
	CONSTRAINT "plans_licensing_model_known" CHECK ("plans"."licensing_model" in ('node_locked', 'floating')),
	CONSTRAINT "plans_term_default_known" CHECK ("plans"."term_default" in ('fixed', 'subscription', 'perpetual', 'trial')),
	CONSTRAINT "plans_slug_format" CHECK ("plans"."slug" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "plans_max_activations" CHECK ("plans"."max_activations" >= 1),
	CONSTRAINT "plans_document_seconds" CHECK ("plans"."document_seconds" > 0),
	CONSTRAINT "plans_offline_document_seconds" CHECK ("plans"."offline_document_seconds" is null or "plans"."offline_document_seconds" > 0),
	CONSTRAINT "plans_grace_seconds" CHECK ("plans"."grace_seconds" >= 0),
	CONSTRAINT "plans_msv" CHECK ("plans"."msv" is null or "plans"."msv" >= 1)
);
--> statement-breakpoint
CREATE TABLE "platform_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"created_by" text,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_tokens_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "platform_tokens_token_hash_format" CHECK ("platform_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "platform_tokens_expires_after_creation" CHECK ("platform_tokens"."expires_at" > "platform_tokens"."created_at")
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
CREATE TABLE "product_hosts" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text,
	"reseller_id" text,
	"host" text NOT NULL,
	"source" text NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"failed_checks" integer DEFAULT 0 NOT NULL,
	"alias_until" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_hosts_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "product_hosts_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "product_hosts_vendor_product_host" UNIQUE("vendor_id","product_id","host"),
	CONSTRAINT "product_hosts_mode" CHECK ("product_hosts"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "product_hosts_failed_checks" CHECK ("product_hosts"."failed_checks" >= 0),
	CONSTRAINT "product_hosts_retired_alias" CHECK ("product_hosts"."retired_at" is null or "product_hosts"."alias_until" is not null),
	CONSTRAINT "product_hosts_source_known" CHECK ("product_hosts"."source" in ('installer', 'txt', 'external')),
	CONSTRAINT "product_hosts_reseller_mode" CHECK ("product_hosts"."reseller_id" is null or "product_hosts"."mode" is not null),
	CONSTRAINT "product_hosts_host_format" CHECK ("product_hosts"."host" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
);
--> statement-breakpoint
CREATE TABLE "product_modes" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"trust_mode" text DEFAULT 'simple' NOT NULL,
	"root_id" text,
	"active_issuer_kid" text,
	"stripe_connection_id" text,
	"went_live_at" timestamp with time zone,
	"package_generated_at" timestamp with time zone,
	CONSTRAINT "product_modes_pk" PRIMARY KEY("vendor_id","product_id","mode"),
	CONSTRAINT "product_modes_mode" CHECK ("product_modes"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "product_modes_trust_mode_known" CHECK ("product_modes"."trust_mode" in ('simple', 'chain'))
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"default_locale" text NOT NULL,
	"src_url" text,
	"hostname_reporting" boolean DEFAULT true NOT NULL,
	"labels_reporting" boolean DEFAULT true NOT NULL,
	"customer_name_in_document" boolean DEFAULT false NOT NULL,
	"sale_mode" text DEFAULT 'sales_led' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "products_vendor_id_slug" UNIQUE("vendor_id","slug"),
	CONSTRAINT "products_sale_mode_known" CHECK ("products"."sale_mode" in ('sales_led', 'self_service', 'hybrid')),
	CONSTRAINT "products_slug_format" CHECK ("products"."slug" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "products_default_locale_format" CHECK ("products"."default_locale" ~ '^[a-z]{2,3}(-[A-Z]{2}|-[A-Z][a-z]{3})?$')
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
	"purged_before" timestamp with time zone,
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
CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "request_logs" (
	"id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text,
	"reseller_id" text,
	"license_id" text,
	"mode" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"method" text NOT NULL,
	"route" text NOT NULL,
	"path" text NOT NULL,
	"status" integer NOT NULL,
	"code" text,
	"operation_id" text,
	"duration_ms" integer NOT NULL,
	"credential_kind" text NOT NULL,
	"credential_id" text,
	"instance_jkt" text,
	"request_id" text NOT NULL,
	"request_headers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_body_redacted" jsonb,
	"response_body_redacted" jsonb,
	CONSTRAINT "request_logs_pk" PRIMARY KEY("id","at"),
	CONSTRAINT "request_logs_mode" CHECK ("request_logs"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$' and "request_logs"."mode" <> 'live'),
	CONSTRAINT "request_logs_product_mode" CHECK ("request_logs"."product_id" is null or "request_logs"."mode" is not null),
	CONSTRAINT "request_logs_credential_kind_known" CHECK ("request_logs"."credential_kind" in ('cookie', 'cli', 'api_key', 'instance'))
) PARTITION BY RANGE ("at");
--> statement-breakpoint
CREATE TABLE "reseller_exchange" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"url" text NOT NULL,
	"token_enc" text NOT NULL,
	"remote_reseller_id" text,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reseller_exchange_pk" PRIMARY KEY("vendor_id","product_id","mode"),
	CONSTRAINT "reseller_exchange_mode" CHECK ("reseller_exchange"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "reseller_exchange_token_enc_format" CHECK ("reseller_exchange"."token_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "resellers" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"topology" text NOT NULL,
	"status" text NOT NULL,
	"vendor_access" text NOT NULL,
	"ceiling" jsonb NOT NULL,
	"plan_id" text,
	"src_host_id" text,
	"contact_email" text NOT NULL,
	"exchange_token_hash" text,
	"report_pull_url" text,
	"report_pull_key_enc" text,
	"paid_through_at" timestamp with time zone,
	"renewal_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resellers_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "resellers_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "resellers_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "resellers_vendor_product_mode_slug" UNIQUE("vendor_id","product_id","mode","slug"),
	CONSTRAINT "resellers_mode" CHECK ("resellers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "resellers_topology_known" CHECK ("resellers"."topology" in ('tenant', 'server')),
	CONSTRAINT "resellers_status_known" CHECK ("resellers"."status" in ('pending_certificate', 'active', 'suspended', 'ended')),
	CONSTRAINT "resellers_vendor_access_known" CHECK ("resellers"."vendor_access" in ('aggregate', 'full')),
	CONSTRAINT "resellers_exchange_token_hash_format" CHECK ("resellers"."exchange_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "resellers_report_pull_key_enc_format" CHECK ("resellers"."report_pull_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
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
	"anonymized_at" timestamp with time zone,
	CONSTRAINT "sales_contacts_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "sales_contacts_mode" CHECK ("sales_contacts"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "sales_contacts_status_known" CHECK ("sales_contacts"."status" in ('new', 'handled'))
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"kind" text DEFAULT 'web' NOT NULL,
	"cli_token_hash" text,
	"mode_max" text,
	"vendor_id" text,
	"user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"auth_method" text NOT NULL,
	"second_factor_at" timestamp with time zone,
	"authenticated_at" timestamp with time zone NOT NULL,
	"reauthenticated_at" timestamp with time zone,
	"reauth_method" text,
	"sso_connection_id" text,
	"idp_mfa" boolean DEFAULT false NOT NULL,
	"last_active_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_key" UNIQUE("token"),
	CONSTRAINT "sessions_cli_token_hash_key" UNIQUE("cli_token_hash"),
	CONSTRAINT "sessions_kind_known" CHECK ("sessions"."kind" in ('web', 'cli')),
	CONSTRAINT "sessions_mode_max_known" CHECK ("sessions"."mode_max" in ('test', 'live')),
	CONSTRAINT "sessions_cli_token" CHECK (("sessions"."kind" = 'cli') = ("sessions"."cli_token_hash" is not null)),
	CONSTRAINT "sessions_cli_mode_max" CHECK (("sessions"."kind" = 'cli') = ("sessions"."mode_max" is not null)),
	CONSTRAINT "sessions_cli_vendor" CHECK ("sessions"."kind" = 'web' or "sessions"."vendor_id" is not null),
	CONSTRAINT "sessions_cli_token_hash_format" CHECK ("sessions"."cli_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "sessions_sso_connection" CHECK (("sessions"."auth_method" = 'sso') = ("sessions"."sso_connection_id" is not null and "sessions"."vendor_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "instance_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "setting_changes" (
	"id" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"vendor_id" text,
	"key" text NOT NULL,
	"old" jsonb,
	"new" jsonb NOT NULL,
	"actor" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "setting_changes_scope_known" CHECK ("setting_changes"."scope" in ('instance', 'vendor')),
	CONSTRAINT "setting_changes_vendor_scope" CHECK (("setting_changes"."scope" = 'vendor') = ("setting_changes"."vendor_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "vendor_settings" (
	"vendor_id" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_settings_pk" PRIMARY KEY("vendor_id","key")
);
--> statement-breakpoint
CREATE TABLE "simulator_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"license_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"scenario" text NOT NULL,
	"instances" integer NOT NULL,
	"minutes" integer NOT NULL,
	"usage_profile" text NOT NULL,
	"status" text NOT NULL,
	"license_key_enc" text,
	"activation_ids" text[] DEFAULT '{}' NOT NULL,
	"summary" jsonb,
	"cancel_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "simulator_runs_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "simulator_runs_mode" CHECK ("simulator_runs"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$' and "simulator_runs"."mode" <> 'live'),
	CONSTRAINT "simulator_runs_status_known" CHECK ("simulator_runs"."status" in ('queued', 'running', 'completed', 'cancelled', 'failed')),
	CONSTRAINT "simulator_runs_scenario_known" CHECK ("simulator_runs"."scenario" in ('activate', 'steady', 'offline', 'server_down')),
	CONSTRAINT "simulator_runs_counts" CHECK ("simulator_runs"."instances" >= 1 and "simulator_runs"."minutes" >= 1),
	CONSTRAINT "simulator_runs_key_while_open" CHECK ("simulator_runs"."license_key_enc" is null or "simulator_runs"."status" in ('queued', 'running')),
	CONSTRAINT "simulator_runs_license_key_enc_format" CHECK ("simulator_runs"."license_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "social_providers" (
	"provider" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_enc" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_providers_provider_known" CHECK ("social_providers"."provider" in ('github', 'google')),
	CONSTRAINT "social_providers_client_secret_enc_format" CHECK ("social_providers"."client_secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "storage_destinations" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"config" jsonb NOT NULL,
	"secrets_enc" text,
	"version" integer DEFAULT 1 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"last_test_at" timestamp with time zone,
	"last_test_kind" text,
	"last_test_ok" boolean,
	"last_test_version" integer,
	"last_test_failed_step" text,
	"last_test_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storage_destinations_name_key" UNIQUE("name"),
	CONSTRAINT "storage_destinations_provider_known" CHECK ("storage_destinations"."provider" in ('s3', 'azureblob', 'gcs', 'b2', 'sftp', 'ftp', 'webdav', 'rclone')),
	CONSTRAINT "storage_destinations_last_test_kind_known" CHECK ("storage_destinations"."last_test_kind" in ('delivery', 'connectivity', 'host_key')),
	CONSTRAINT "storage_destinations_last_test_failed_step_known" CHECK ("storage_destinations"."last_test_failed_step" in ('connect', 'write', 'list', 'read', 'delete')),
	CONSTRAINT "storage_destinations_secrets_enc_format" CHECK ("storage_destinations"."secrets_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "storage_destinations_positive_version" CHECK ("storage_destinations"."version" >= 1),
	CONSTRAINT "storage_destinations_last_test_complete" CHECK (num_nonnulls("storage_destinations"."last_test_at", "storage_destinations"."last_test_kind", "storage_destinations"."last_test_ok", "storage_destinations"."last_test_version") in (0, 4))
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
	"billing_portal_configuration_id" text,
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
	"sync_requested_at" timestamp with time zone,
	"sync_retry_at" timestamp with time zone,
	"sync_attempts" integer DEFAULT 0 NOT NULL,
	"sync_failing_since" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "subscriptions_mode" CHECK ("subscriptions"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "subscriptions_kind_known" CHECK ("subscriptions"."kind" in ('license', 'support', 'reseller')),
	CONSTRAINT "subscriptions_status_known" CHECK ("subscriptions"."status" in ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused')),
	CONSTRAINT "subscriptions_license_by_kind" CHECK (("subscriptions"."kind" = 'reseller') = ("subscriptions"."license_id" is null)),
	CONSTRAINT "subscriptions_reseller_kind" CHECK ("subscriptions"."kind" <> 'reseller' or "subscriptions"."reseller_id" is not null),
	CONSTRAINT "subscriptions_period" CHECK ("subscriptions"."current_period_start" is null or "subscriptions"."current_period_end" is null or "subscriptions"."current_period_end" > "subscriptions"."current_period_start"),
	CONSTRAINT "subscriptions_sync_attempts" CHECK ("subscriptions"."sync_attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "test_data_purges" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text,
	"mode" text DEFAULT 'test' NOT NULL,
	"requested_by" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"step" text,
	"carry" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"deleted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "test_data_purges_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "test_data_purges_mode" CHECK ("test_data_purges"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$' and "test_data_purges"."mode" <> 'live'),
	CONSTRAINT "test_data_purges_status_known" CHECK ("test_data_purges"."status" in ('pending', 'running', 'done', 'failed')),
	CONSTRAINT "test_data_purges_finished" CHECK (("test_data_purges"."status" = 'done') = ("test_data_purges"."finished_at" is not null))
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
	CONSTRAINT "text_overrides_locale_format" CHECK ("text_overrides"."locale" ~ '^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$')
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
CREATE TABLE "trial_requests" (
	"id_hash" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"request" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trial_requests_mode" CHECK ("trial_requests"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "trial_requests_id_hash_format" CHECK ("trial_requests"."id_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "trial_requests_expires_after_creation" CHECK ("trial_requests"."expires_at" > "trial_requests"."created_at")
);
--> statement-breakpoint
CREATE TABLE "trials" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"store_customer_id" text,
	"source" text NOT NULL,
	"instance_jkt" text,
	"instance_public_key" text,
	"nonce_hash" text,
	"request_id_hash" text,
	"ends_at" timestamp with time zone NOT NULL,
	"self_extended_at" timestamp with time zone,
	"ending_noticed_at" timestamp with time zone,
	"sales_extended_seconds" integer DEFAULT 0 NOT NULL,
	"converted_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trials_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "trials_license" UNIQUE("vendor_id","product_id","mode","license_id"),
	CONSTRAINT "trials_customer" UNIQUE("vendor_id","product_id","mode","customer_id"),
	CONSTRAINT "trials_store_customer" UNIQUE("vendor_id","product_id","mode","store_customer_id"),
	CONSTRAINT "trials_mode" CHECK ("trials"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "trials_source_known" CHECK ("trials"."source" in ('instance', 'store', 'sales')),
	CONSTRAINT "trials_nonce_hash_format" CHECK ("trials"."nonce_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "trials_request_id_hash_format" CHECK ("trials"."request_id_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "trials_instance_public_key_format" CHECK ("trials"."instance_public_key" ~ '^[A-Za-z0-9_-]+$' and char_length("trials"."instance_public_key") = 2646),
	CONSTRAINT "trials_instance_source" CHECK ("trials"."source" <> 'store' or "trials"."instance_jkt" is null),
	CONSTRAINT "trials_store_customer_source" CHECK (("trials"."source" = 'sales') = ("trials"."store_customer_id" is null)),
	CONSTRAINT "trials_request_source" CHECK (("trials"."source" = 'instance') = ("trials"."instance_public_key" is not null and "trials"."nonce_hash" is not null)),
	CONSTRAINT "trials_instance_key" CHECK ("trials"."instance_public_key" is null or "trials"."instance_jkt" is not null),
	CONSTRAINT "trials_request_id_source" CHECK ("trials"."request_id_hash" is null or "trials"."source" = 'instance'),
	CONSTRAINT "trials_sales_extended_seconds" CHECK ("trials"."sales_extended_seconds" >= 0)
);
--> statement-breakpoint
CREATE TABLE "issuer_certificates" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kid" text NOT NULL,
	"root_id" text NOT NULL,
	"token" text NOT NULL,
	"nbf" timestamp with time zone NOT NULL,
	"exp" timestamp with time zone NOT NULL,
	"ceiling" jsonb NOT NULL,
	"scheduled" boolean DEFAULT false NOT NULL,
	"installed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issuer_certificates_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "issuer_certificates_mode" CHECK ("issuer_certificates"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "issuer_certificates_window" CHECK ("issuer_certificates"."exp" > "issuer_certificates"."nbf")
);
--> statement-breakpoint
CREATE TABLE "issuer_keys" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kid" text NOT NULL,
	"public_key" text NOT NULL,
	"private_key_enc" text,
	"kms_key_id" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issuer_keys_pk" PRIMARY KEY("vendor_id","product_id","mode","kid"),
	CONSTRAINT "issuer_keys_mode" CHECK ("issuer_keys"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "issuer_keys_status_known" CHECK ("issuer_keys"."status" in ('pending', 'active', 'retired')),
	CONSTRAINT "issuer_keys_public_key_format" CHECK ("issuer_keys"."public_key" ~ '^[A-Za-z0-9_-]+$' and char_length("issuer_keys"."public_key") = 2646),
	CONSTRAINT "issuer_keys_private_key_enc_format" CHECK ("issuer_keys"."private_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "issuer_keys_one_custody" CHECK (num_nonnulls("issuer_keys"."private_key_enc", "issuer_keys"."kms_key_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "revocation_lists" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"root_id" text NOT NULL,
	"seq" bigint NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "revocation_lists_pk" PRIMARY KEY("vendor_id","product_id","mode","root_id","seq"),
	CONSTRAINT "revocation_lists_mode" CHECK ("revocation_lists"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$')
);
--> statement-breakpoint
CREATE TABLE "revoked_issuers" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"root_id" text NOT NULL,
	"kid" text NOT NULL,
	"revoked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "revoked_issuers_pk" PRIMARY KEY("vendor_id","product_id","mode","kid"),
	CONSTRAINT "revoked_issuers_mode" CHECK ("revoked_issuers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$')
);
--> statement-breakpoint
CREATE TABLE "roots" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"public_key" text NOT NULL,
	"kid" text GENERATED ALWAYS AS (rtrim(translate(encode(sha256(('{"alg":"mldsa65-ed25519","kty":"AKP","pub":"' || regexp_replace("public_key", '^mk_pub_[a-z]+_', '') || '"}')::bytea), 'base64'), '+/', '-_'), '=')) STORED NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"custody" text NOT NULL,
	"private_key_enc" text,
	"kms_key_id" text,
	"backup_downloaded_at" timestamp with time zone,
	"min_version" text,
	"promoted_at" timestamp with time zone,
	"certificates_until" timestamp with time zone,
	"certified_subs" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roots_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "roots_kid_key" UNIQUE("kid"),
	CONSTRAINT "roots_mode" CHECK ("roots"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "roots_status_known" CHECK ("roots"."status" in ('active', 'retired', 'compromised')),
	CONSTRAINT "roots_custody_known" CHECK ("roots"."custody" in ('server', 'root_app', 'kms')),
	CONSTRAINT "roots_private_key_enc_format" CHECK ("roots"."private_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "roots_server_custody" CHECK ("roots"."private_key_enc" is null or "roots"."custody" = 'server'),
	CONSTRAINT "roots_active_server_key" CHECK ("roots"."status" <> 'active' or "roots"."custody" <> 'server' or "roots"."private_key_enc" is not null),
	CONSTRAINT "roots_compromised_sealed" CHECK ("roots"."status" <> 'compromised' or "roots"."private_key_enc" is null),
	CONSTRAINT "roots_public_key_format" CHECK ("roots"."public_key" ~ '^mk_pub_(live|test|dev)_[A-Za-z0-9_-]+$' and char_length("roots"."public_key") = case when starts_with("roots"."public_key", 'mk_pub_dev_') then 2657 else 2658 end),
	CONSTRAINT "roots_kms_custody" CHECK (("roots"."custody" = 'kms') = ("roots"."kms_key_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "two_factors" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"failed_verification_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"last_totp_step" integer,
	CONSTRAINT "two_factors_user_id_key" UNIQUE("user_id"),
	CONSTRAINT "two_factors_secret_format" CHECK ("two_factors"."secret" ~ '^(\$ba\$[0-9]+\$)?([0-9a-f]{2}){41,}$'),
	CONSTRAINT "two_factors_backup_codes_format" CHECK ("two_factors"."backup_codes" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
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
	CONSTRAINT "usage_invoice_items_kind_known" CHECK ("usage_invoice_items"."kind" in ('renewal_draft', 'separate_invoice', 'final', 'prepaid_adjustment', 'adjustment_credit')),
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
	"dispute_resolved_at" timestamp with time zone,
	"dispute_resolution" text,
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
CREATE TABLE "usage_reports" (
	"id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"activation_id" text NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"usage" jsonb NOT NULL,
	"version" text,
	CONSTRAINT "usage_reports_pk" PRIMARY KEY("id","reported_at"),
	CONSTRAINT "usage_reports_mode" CHECK ("usage_reports"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "usage_reports_source_known" CHECK ("usage_reports"."source" in ('online', 'offline'))
) PARTITION BY RANGE ("reported_at");
--> statement-breakpoint
CREATE TABLE "usage_rollup_cursors" (
	"vendor_id" text NOT NULL,
	"received_through" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_rollup_cursors_pk" PRIMARY KEY("vendor_id")
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_change_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text NOT NULL,
	"new_email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_change_requests_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "email_change_requests_token_hash_format" CHECK ("email_change_requests"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"is_instance_operator" boolean DEFAULT false NOT NULL,
	"image" text,
	"locale" text,
	"deactivated_at" timestamp with time zone,
	"provisioned_by_connection_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_key" UNIQUE("email"),
	CONSTRAINT "users_locale_format" CHECK ("users"."locale" ~ '^[a-z]{2,3}(-[A-Z]{2}|-[A-Z][a-z]{3})?$')
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_kek" (
	"vendor_id" text NOT NULL,
	"version" integer NOT NULL,
	"wrapped_dek" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_kek_pk" PRIMARY KEY("vendor_id","version"),
	CONSTRAINT "vendor_kek_wrapped_dek_format" CHECK ("vendor_kek"."wrapped_dek" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "vendor_kek_status_known" CHECK ("vendor_kek"."status" in ('active', 'retiring', 'lost', 'destroyed')),
	CONSTRAINT "vendor_kek_version_positive" CHECK ("vendor_kek"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"previous_slug" text,
	"slug_alias_until" timestamp with time zone,
	"slug_changed_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"region_key" text,
	"deletion_requested_at" timestamp with time zone,
	"reserved_until" timestamp with time zone,
	"moved_to_url" text,
	"moved_at" timestamp with time zone,
	"reserved_hosts" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendors_slug_key" UNIQUE("slug"),
	CONSTRAINT "vendors_previous_slug_key" UNIQUE("previous_slug"),
	CONSTRAINT "vendors_status_known" CHECK ("vendors"."status" in ('active', 'read_only', 'restricted', 'suspended', 'moving', 'deleting', 'deleted')),
	CONSTRAINT "vendors_slug_format" CHECK ("vendors"."slug" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "vendors_previous_slug_format" CHECK ("vendors"."previous_slug" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
	CONSTRAINT "vendors_previous_slug_slug_alias_until" CHECK (("vendors"."previous_slug" is null) = ("vendors"."slug_alias_until" is null))
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"webhook_id" text,
	"listen_session_id" text,
	"event_id" text NOT NULL,
	"event_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_response_code" integer,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retry_window_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_deliveries_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "webhook_deliveries_mode" CHECK ("webhook_deliveries"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "webhook_deliveries_one_target" CHECK (("webhook_deliveries"."webhook_id" is null) <> ("webhook_deliveries"."listen_session_id" is null)),
	CONSTRAINT "webhook_deliveries_status_known" CHECK ("webhook_deliveries"."status" in ('pending', 'delivered', 'failed', 'dead')),
	CONSTRAINT "webhook_deliveries_delivered_shape" CHECK (("webhook_deliveries"."status" = 'delivered') = ("webhook_deliveries"."delivered_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"url" text NOT NULL,
	"secret_enc" text NOT NULL,
	"previous_secret_enc" text,
	"previous_secret_until" timestamp with time zone,
	"events" text[] NOT NULL,
	"product_ids" text[],
	"reseller_id" text,
	"reseller_product_id" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhooks_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "webhooks_mode" CHECK ("webhooks"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "webhooks_reseller_id_reseller_product_id" CHECK (("webhooks"."reseller_id" is null) = ("webhooks"."reseller_product_id" is null)),
	CONSTRAINT "webhooks_reseller_product_ids" CHECK ("webhooks"."reseller_id" is null or "webhooks"."product_ids" is not distinct from array["webhooks"."reseller_product_id"]),
	CONSTRAINT "webhooks_secret_enc_format" CHECK ("webhooks"."secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "webhooks_previous_secret_enc_format" CHECK ("webhooks"."previous_secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "webhooks_previous_secret_enc_previous_secret_until" CHECK (("webhooks"."previous_secret_enc" is null) = ("webhooks"."previous_secret_until" is null))
);
--> statement-breakpoint
CREATE TABLE "airgap_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"direction" text NOT NULL,
	"relay_id" text,
	"request_count" integer NOT NULL,
	"ok_count" integer NOT NULL,
	"error_count" integer NOT NULL,
	"input_sha256" text NOT NULL,
	"result" jsonb NOT NULL,
	"uploaded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "airgap_batches_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "airgap_batches_mode" CHECK ("airgap_batches"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "airgap_batches_direction_known" CHECK ("airgap_batches"."direction" in ('in', 'out')),
	CONSTRAINT "airgap_batches_input_sha256_format" CHECK ("airgap_batches"."input_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "airgap_batches_counts" CHECK ("airgap_batches"."ok_count" >= 0 and "airgap_batches"."error_count" >= 0 and "airgap_batches"."ok_count" + "airgap_batches"."error_count" = "airgap_batches"."request_count")
);
--> statement-breakpoint
CREATE TABLE "relays" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"name" text NOT NULL,
	"license_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"public_key" text NOT NULL,
	"kid" text GENERATED ALWAYS AS (rtrim(translate(encode(sha256(('{"alg":"mldsa65-ed25519","kty":"AKP","pub":"' || "public_key" || '"}')::bytea), 'base64'), '+/', '-_'), '=')) STORED NOT NULL,
	"last_import_at" timestamp with time zone,
	"last_export_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relays_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "relays_kid" UNIQUE("vendor_id","product_id","mode","kid"),
	CONSTRAINT "relays_public_key_format" CHECK ("relays"."public_key" ~ '^[A-Za-z0-9_-]+$' and char_length("relays"."public_key") = 2646),
	CONSTRAINT "relays_mode" CHECK ("relays"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$')
);
--> statement-breakpoint
CREATE TABLE "audit_chain" (
	"vendor_id" text NOT NULL,
	"day" date NOT NULL,
	"first_event_id" text,
	"last_event_id" text,
	"count" integer NOT NULL,
	"hash" text NOT NULL,
	"prev_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_chain_pk" PRIMARY KEY("vendor_id","day"),
	CONSTRAINT "audit_chain_hash_format" CHECK ("audit_chain"."hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_chain_prev_hash_format" CHECK ("audit_chain"."prev_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_chain_count" CHECK ("audit_chain"."count" >= 0),
	CONSTRAINT "audit_chain_events" CHECK (("audit_chain"."count" = 0) = ("audit_chain"."first_event_id" is null) and ("audit_chain"."first_event_id" is null) = ("audit_chain"."last_event_id" is null))
);
--> statement-breakpoint
CREATE TABLE "audit_export_parts" (
	"vendor_id" text NOT NULL,
	"audit_export_id" text NOT NULL,
	"seq" integer NOT NULL,
	"is_last" boolean NOT NULL,
	"bytes_enc" text NOT NULL,
	CONSTRAINT "audit_export_parts_pk" PRIMARY KEY("audit_export_id","seq"),
	CONSTRAINT "audit_export_parts_bytes_enc_format" CHECK ("audit_export_parts"."bytes_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "audit_export_parts_seq" CHECK ("audit_export_parts"."seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "audit_exports" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"filters" jsonb NOT NULL,
	"format" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"file_sha256" text,
	"expires_at" timestamp with time zone NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_exports_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "audit_exports_format_known" CHECK ("audit_exports"."format" in ('jsonl', 'csv')),
	CONSTRAINT "audit_exports_status_known" CHECK ("audit_exports"."status" in ('pending', 'ready', 'failed', 'expired')),
	CONSTRAINT "audit_exports_file_sha256_format" CHECK ("audit_exports"."file_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_exports_ready_file" CHECK ("audit_exports"."status" <> 'ready' or "audit_exports"."file_sha256" is not null)
);
--> statement-breakpoint
CREATE TABLE "audit_settings" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"retention_days" integer NOT NULL,
	"hash_chain_enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_settings_retention_days" CHECK ("audit_settings"."retention_days" >= 1)
);
--> statement-breakpoint
CREATE TABLE "brand_assignments" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"locale" text,
	"brand_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_assignments_product_locale" UNIQUE NULLS NOT DISTINCT("vendor_id","product_id","locale")
);
--> statement-breakpoint
CREATE TABLE "distribution_brand_assets" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"distribution_brand_id" text NOT NULL,
	"sha256" text NOT NULL,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_brand_assets_pk" PRIMARY KEY("distribution_brand_id","sha256"),
	CONSTRAINT "distribution_brand_assets_mode" CHECK ("distribution_brand_assets"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "distribution_brand_assets_sha256_format" CHECK ("distribution_brand_assets"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "distribution_brand_assets_size" CHECK ("distribution_brand_assets"."size" = octet_length("distribution_brand_assets"."bytes"))
);
--> statement-breakpoint
CREATE TABLE "distribution_brand_schemas" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"version" integer NOT NULL,
	"schema" jsonb NOT NULL,
	"asset_slots" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_brand_schemas_pk" PRIMARY KEY("vendor_id","product_id","version"),
	CONSTRAINT "distribution_brand_schemas_version" CHECK ("distribution_brand_schemas"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "distribution_brand_versions" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"distribution_brand_id" text NOT NULL,
	"version" integer NOT NULL,
	"schema_version" integer NOT NULL,
	"brand" jsonb NOT NULL,
	"assets" jsonb NOT NULL,
	"token" text,
	"signed_at" timestamp with time zone,
	"exp" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_brand_versions_pk" PRIMARY KEY("distribution_brand_id","version"),
	CONSTRAINT "distribution_brand_versions_mode" CHECK ("distribution_brand_versions"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "distribution_brand_versions_version" CHECK ("distribution_brand_versions"."version" >= 1),
	CONSTRAINT "distribution_brand_versions_signed" CHECK (("distribution_brand_versions"."token" is null) = ("distribution_brand_versions"."signed_at" is null) and ("distribution_brand_versions"."token" is null) = ("distribution_brand_versions"."exp" is null))
);
--> statement-breakpoint
CREATE TABLE "distribution_brands" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"name" text NOT NULL,
	"current_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_brands_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "distribution_brands_mode" CHECK ("distribution_brands"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "distribution_brands_current_version" CHECK ("distribution_brands"."current_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "distribution_issuer_certificates" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kid" text NOT NULL,
	"root_id" text NOT NULL,
	"token" text NOT NULL,
	"exp" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_issuer_certificates_pk" PRIMARY KEY("vendor_id","product_id","mode","kid","root_id"),
	CONSTRAINT "distribution_issuer_certificates_mode" CHECK ("distribution_issuer_certificates"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$')
);
--> statement-breakpoint
CREATE TABLE "distribution_issuers" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kid" text NOT NULL,
	"public_key" text NOT NULL,
	"private_key_enc" text,
	"kms_key_id" text,
	"custody" text NOT NULL,
	"certificate" text,
	"exp" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_issuers_pk" PRIMARY KEY("vendor_id","product_id","mode","kid"),
	CONSTRAINT "distribution_issuers_mode" CHECK ("distribution_issuers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "distribution_issuers_custody_known" CHECK ("distribution_issuers"."custody" in ('server', 'root_app', 'kms')),
	CONSTRAINT "distribution_issuers_status_known" CHECK ("distribution_issuers"."status" in ('pending', 'active', 'retired', 'revoked')),
	CONSTRAINT "distribution_issuers_public_key_format" CHECK ("distribution_issuers"."public_key" ~ '^[A-Za-z0-9_-]+$' and char_length("distribution_issuers"."public_key") = 2646),
	CONSTRAINT "distribution_issuers_private_key_enc_format" CHECK ("distribution_issuers"."private_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "distribution_issuers_server_custody" CHECK ("distribution_issuers"."private_key_enc" is null or "distribution_issuers"."custody" = 'server'),
	CONSTRAINT "distribution_issuers_kms_custody" CHECK (("distribution_issuers"."custody" = 'kms') = ("distribution_issuers"."kms_key_id" is not null)),
	CONSTRAINT "distribution_issuers_certified" CHECK ("distribution_issuers"."status" = 'pending' or ("distribution_issuers"."certificate" is not null and "distribution_issuers"."exp" is not null))
);
--> statement-breakpoint
CREATE TABLE "emission_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text NOT NULL,
	"period" text NOT NULL,
	"token" text NOT NULL,
	"data" jsonb NOT NULL,
	"issuer_kid" text NOT NULL,
	"verified_at" timestamp with time zone,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "emission_reports_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "emission_reports_mode" CHECK ("emission_reports"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "emission_reports_period_format" CHECK ("emission_reports"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "emission_reports_source_known" CHECK ("emission_reports"."source" in ('generated', 'uploaded', 'pulled')),
	CONSTRAINT "emission_reports_status_known" CHECK ("emission_reports"."status" in ('valid', 'invalid', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "environments" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"slug" text NOT NULL,
	"mode" text NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environments_pk" PRIMARY KEY("vendor_id","product_id","slug"),
	CONSTRAINT "environments_vendor_product_mode" UNIQUE("vendor_id","product_id","mode"),
	CONSTRAINT "environments_mode" CHECK ("environments"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "environments_slug_format" CHECK ("environments"."slug" ~ '^[a-z0-9-]{1,20}$'),
	CONSTRAINT "environments_color_format" CHECK ("environments"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "environments_mode_of_slug" CHECK ("environments"."mode" = 'e_' || "environments"."slug")
);
--> statement-breakpoint
CREATE TABLE "floating_leases" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"license_id" text NOT NULL,
	"activation_id" text NOT NULL,
	"kind" text NOT NULL,
	"jti" text NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "floating_leases_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "floating_leases_jti" UNIQUE("jti"),
	CONSTRAINT "floating_leases_mode" CHECK ("floating_leases"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "floating_leases_kind_known" CHECK ("floating_leases"."kind" in ('lease', 'borrow')),
	CONSTRAINT "floating_leases_window" CHECK ("floating_leases"."expires_at" > "floating_leases"."granted_at")
);
--> statement-breakpoint
CREATE TABLE "ha_nodes" (
	"id" text PRIMARY KEY NOT NULL,
	"hostname" text NOT NULL,
	"version" text NOT NULL,
	"roles" text[] NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ha_nodes_roles_known" CHECK (cardinality("ha_nodes"."roles") > 0 and "ha_nodes"."roles" <@ array['api', 'worker']::text[])
);
--> statement-breakpoint
CREATE TABLE "kms_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"provider" text NOT NULL,
	"mldsa_key_ref" text NOT NULL,
	"ed25519_key_ref" text NOT NULL,
	"public_key" text NOT NULL,
	"kid" text GENERATED ALWAYS AS (rtrim(translate(encode(sha256(('{"alg":"mldsa65-ed25519","kty":"AKP","pub":"' || "public_key" || '"}')::bytea), 'base64'), '+/', '-_'), '=')) STORED NOT NULL,
	"purpose" text NOT NULL,
	"credentials_enc" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kms_keys_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "kms_keys_provider_known" CHECK ("kms_keys"."provider" in ('gcp_kms', 'pkcs11', 'aws_kms')),
	CONSTRAINT "kms_keys_purpose_known" CHECK ("kms_keys"."purpose" in ('issuer', 'distribution', 'root')),
	CONSTRAINT "kms_keys_status_known" CHECK ("kms_keys"."status" in ('active', 'failing', 'retired')),
	CONSTRAINT "kms_keys_credentials_enc_format" CHECK ("kms_keys"."credentials_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "kms_keys_public_key_format" CHECK ("kms_keys"."public_key" ~ '^[A-Za-z0-9_-]+$' and char_length("kms_keys"."public_key") = 2646)
);
--> statement-breakpoint
CREATE TABLE "report_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"kind" text NOT NULL,
	"params" jsonb NOT NULL,
	"schedule" text,
	"recipients" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"file_sha256" text,
	"bytes_enc" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_runs_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "report_runs_kind_known" CHECK ("report_runs"."kind" in ('cohorts', 'trial_funnel', 'churn', 'mrr_movements')),
	CONSTRAINT "report_runs_status_known" CHECK ("report_runs"."status" in ('pending', 'running', 'ready', 'failed')),
	CONSTRAINT "report_runs_file_sha256_format" CHECK ("report_runs"."file_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "report_runs_bytes_enc_format" CHECK ("report_runs"."bytes_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "report_runs_ready_file" CHECK ("report_runs"."status" <> 'ready' or ("report_runs"."file_sha256" is not null and "report_runs"."bytes_enc" is not null and "report_runs"."expires_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "reseller_issuer_certificates" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"kid" text NOT NULL,
	"root_id" text NOT NULL,
	"token" text NOT NULL,
	"nbf" timestamp with time zone NOT NULL,
	"exp" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reseller_issuer_certificates_pk" PRIMARY KEY("vendor_id","product_id","mode","kid","root_id"),
	CONSTRAINT "reseller_issuer_certificates_mode" CHECK ("reseller_issuer_certificates"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "reseller_issuer_certificates_window" CHECK ("reseller_issuer_certificates"."exp" > "reseller_issuer_certificates"."nbf")
);
--> statement-breakpoint
CREATE TABLE "reseller_issuers" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text NOT NULL,
	"kid" text NOT NULL,
	"public_key" text NOT NULL,
	"private_key_enc" text,
	"kms_key_id" text,
	"certificate" text,
	"cap" text[] DEFAULT '{}'::text[] NOT NULL,
	"nbf" timestamp with time zone,
	"exp" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reseller_issuers_pk" PRIMARY KEY("vendor_id","product_id","mode","kid"),
	CONSTRAINT "reseller_issuers_mode" CHECK ("reseller_issuers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "reseller_issuers_status_known" CHECK ("reseller_issuers"."status" in ('pending', 'active', 'retired', 'revoked')),
	CONSTRAINT "reseller_issuers_public_key_format" CHECK ("reseller_issuers"."public_key" ~ '^[A-Za-z0-9_-]+$' and char_length("reseller_issuers"."public_key") = 2646),
	CONSTRAINT "reseller_issuers_private_key_enc_format" CHECK ("reseller_issuers"."private_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "reseller_issuers_certified" CHECK ("reseller_issuers"."status" = 'pending' or ("reseller_issuers"."certificate" is not null and "reseller_issuers"."nbf" is not null and "reseller_issuers"."exp" is not null)),
	CONSTRAINT "reseller_issuers_window" CHECK ("reseller_issuers"."exp" > "reseller_issuers"."nbf")
);
--> statement-breakpoint
CREATE TABLE "reseller_members" (
	"vendor_id" text NOT NULL,
	"reseller_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reseller_members_pk" PRIMARY KEY("reseller_id","user_id"),
	CONSTRAINT "reseller_members_vendor_reseller_user" UNIQUE("vendor_id","reseller_id","user_id"),
	CONSTRAINT "reseller_members_role_known" CHECK ("reseller_members"."role" in ('reseller_admin', 'reseller_sales', 'reseller_support', 'reseller_viewer'))
);
--> statement-breakpoint
CREATE TABLE "product_role_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"role" text,
	"custom_role_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_role_grants_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "product_role_grants_subject_product" UNIQUE("vendor_id","subject_kind","subject_id","product_id"),
	CONSTRAINT "product_role_grants_subject_kind_known" CHECK ("product_role_grants"."subject_kind" in ('user', 'scim_group', 'api_key')),
	CONSTRAINT "product_role_grants_role_known" CHECK ("product_role_grants"."role" in ('admin', 'developer', 'sales', 'support', 'viewer')),
	CONSTRAINT "product_role_grants_one_role" CHECK (num_nonnulls("product_role_grants"."role", "product_role_grants"."custom_role_id") = 1),
	CONSTRAINT "product_role_grants_api_key_role" CHECK ("product_role_grants"."subject_kind" <> 'api_key' or "product_role_grants"."role" is not null)
);
--> statement-breakpoint
CREATE TABLE "role_definitions" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"permissions" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "role_definitions_vendor_tk" UNIQUE("vendor_id","id")
);
--> statement-breakpoint
CREATE TABLE "scim_group_mappings" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"scim_group_id" text NOT NULL,
	"role" text,
	"custom_role_id" text,
	"product_ids" text[],
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scim_group_mappings_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "scim_group_mappings_role_known" CHECK ("scim_group_mappings"."role" in ('admin', 'developer', 'sales', 'support', 'viewer')),
	CONSTRAINT "scim_group_mappings_one_role" CHECK (num_nonnulls("scim_group_mappings"."role", "scim_group_mappings"."custom_role_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "scim_group_members" (
	"vendor_id" text NOT NULL,
	"scim_group_id" text NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "scim_group_members_pk" PRIMARY KEY("scim_group_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "scim_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"sso_connection_id" text NOT NULL,
	"display_name" text NOT NULL,
	"external_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scim_groups_vendor_tk" UNIQUE("vendor_id","id")
);
--> statement-breakpoint
CREATE TABLE "scim_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"sso_connection_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"created_by" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scim_tokens_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "scim_tokens_token_hash" UNIQUE("token_hash"),
	CONSTRAINT "scim_tokens_token_hash_format" CHECK ("scim_tokens"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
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
CREATE TABLE "siem_destinations" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"config" jsonb NOT NULL,
	"secret_enc" text NOT NULL,
	"event_filter" text[] DEFAULT '{}'::text[] NOT NULL,
	"product_ids" text[],
	"cursor_at" timestamp with time zone,
	"cursor_event_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"last_delivered_at" timestamp with time zone,
	"failing_since" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "siem_destinations_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "siem_destinations_provider_known" CHECK ("siem_destinations"."provider" in ('http', 'splunk', 'datadog', 'elasticsearch', 'loki', 'betterstack')),
	CONSTRAINT "siem_destinations_status_known" CHECK ("siem_destinations"."status" in ('active', 'paused', 'failing')),
	CONSTRAINT "siem_destinations_secret_enc_format" CHECK ("siem_destinations"."secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "siem_destinations_attempts" CHECK ("siem_destinations"."attempts" >= 0),
	CONSTRAINT "siem_destinations_cursor" CHECK (("siem_destinations"."cursor_at" is null) = ("siem_destinations"."cursor_event_id" is null))
);
--> statement-breakpoint
CREATE TABLE "sso_auth_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"sso_connection_id" text NOT NULL,
	"purpose" text NOT NULL,
	"session_id" text,
	"link_user_id" text,
	"link_subject" text,
	"browser_binding_hash" text NOT NULL,
	"oidc_state" text,
	"oidc_nonce" text,
	"oidc_code_verifier" text,
	"saml_request_id" text,
	"result_subject" text,
	"result_email" text,
	"result_name" text,
	"result_idp_mfa" boolean,
	"result_email_verified" boolean,
	"result_claims" jsonb,
	"result_error" text,
	"return_path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sso_auth_requests_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "sso_auth_requests_purpose_known" CHECK ("sso_auth_requests"."purpose" in ('login', 'test', 'reauth', 'link')),
	CONSTRAINT "sso_auth_requests_browser_binding_hash_format" CHECK ("sso_auth_requests"."browser_binding_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "sso_auth_requests_relative_return_path" CHECK ("sso_auth_requests"."return_path" like '/%' and "sso_auth_requests"."return_path" not like '//%'),
	CONSTRAINT "sso_auth_requests_link_user" CHECK (("sso_auth_requests"."purpose" = 'link') = ("sso_auth_requests"."link_user_id" is not null and "sso_auth_requests"."link_subject" is not null)),
	CONSTRAINT "sso_auth_requests_reauth_session" CHECK ("sso_auth_requests"."purpose" <> 'reauth' or "sso_auth_requests"."session_id" is not null),
	CONSTRAINT "sso_auth_requests_expires_after_creation" CHECK ("sso_auth_requests"."expires_at" > "sso_auth_requests"."created_at")
);
--> statement-breakpoint
CREATE TABLE "sso_connection_domains" (
	"vendor_id" text NOT NULL,
	"sso_connection_id" text NOT NULL,
	"domain_id" text NOT NULL,
	CONSTRAINT "sso_connection_domains_pk" PRIMARY KEY("sso_connection_id","domain_id")
);
--> statement-breakpoint
CREATE TABLE "sso_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"protocol" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"config" jsonb NOT NULL,
	"secrets_enc" text,
	"jit_provisioning" boolean DEFAULT true NOT NULL,
	"last_test_passed_at" timestamp with time zone,
	"identity_changed_at" timestamp with time zone,
	"first_activated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sso_connections_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "sso_connections_protocol_known" CHECK ("sso_connections"."protocol" in ('oidc', 'saml')),
	CONSTRAINT "sso_connections_status_known" CHECK ("sso_connections"."status" in ('draft', 'active', 'disabled')),
	CONSTRAINT "sso_connections_secrets_enc_format" CHECK ("sso_connections"."secrets_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "sso_identities" (
	"vendor_id" text NOT NULL,
	"sso_connection_id" text NOT NULL,
	"subject" text NOT NULL,
	"user_id" text NOT NULL,
	"created_by_connection" boolean NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sso_identities_pk" PRIMARY KEY("sso_connection_id","subject")
);
--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activation_links" ADD CONSTRAINT "activation_links_activations_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id","activation_id") REFERENCES "public"."activations"("vendor_id","product_id","mode","license_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activations" ADD CONSTRAINT "activations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activations" ADD CONSTRAINT "activations_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activations" ADD CONSTRAINT "activations_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activations" ADD CONSTRAINT "activations_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_requests" ADD CONSTRAINT "offline_requests_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_requests" ADD CONSTRAINT "offline_requests_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_requests" ADD CONSTRAINT "offline_requests_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_resellers_fk" FOREIGN KEY ("vendor_id","reseller_product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_issuer_keys_fk" FOREIGN KEY ("vendor_id","product_id","mode","manifest_kid") REFERENCES "public"."issuer_keys"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_policies" ADD CONSTRAINT "auth_policies_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_assets" ADD CONSTRAINT "brand_assets_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_assets" ADD CONSTRAINT "brand_assets_brands_fk" FOREIGN KEY ("vendor_id","brand_id") REFERENCES "public"."brands"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_domains" ADD CONSTRAINT "brand_domains_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_domains" ADD CONSTRAINT "brand_domains_brands_fk" FOREIGN KEY ("vendor_id","brand_id") REFERENCES "public"."brands"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_domains" ADD CONSTRAINT "brand_domains_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_palette_tokens" ADD CONSTRAINT "brand_palette_tokens_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_palette_tokens" ADD CONSTRAINT "brand_palette_tokens_brands_fk" FOREIGN KEY ("vendor_id","brand_id") REFERENCES "public"."brands"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "break_glass" ADD CONSTRAINT "break_glass_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_features" ADD CONSTRAINT "product_features_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_features" ADD CONSTRAINT "product_features_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_limits" ADD CONSTRAINT "product_limits_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_limits" ADD CONSTRAINT "product_limits_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_limits" ADD CONSTRAINT "product_limits_product_features_fk" FOREIGN KEY ("vendor_id","product_id","feature_key") REFERENCES "public"."product_features"("vendor_id","product_id","key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_metadata_schemas" ADD CONSTRAINT "product_metadata_schemas_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_metadata_schemas" ADD CONSTRAINT "product_metadata_schemas_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_integrations" ADD CONSTRAINT "chat_integrations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_chat_integrations_fk" FOREIGN KEY ("vendor_id","chat_integration_id") REFERENCES "public"."chat_integrations"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_notification_events_fk" FOREIGN KEY ("vendor_id","notification_event_id") REFERENCES "public"."notification_events"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_logins" ADD CONSTRAINT "cli_logins_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cli_logins" ADD CONSTRAINT "cli_logins_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_billing_settings" ADD CONSTRAINT "platform_billing_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_subscriptions" ADD CONSTRAINT "vendor_subscriptions_plan_id_cloud_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."cloud_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_subscriptions" ADD CONSTRAINT "vendor_subscriptions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_exports" ADD CONSTRAINT "data_exports_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_exports" ADD CONSTRAINT "data_exports_requested_by_fk" FOREIGN KEY ("vendor_id","requested_by") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_imports" ADD CONSTRAINT "data_imports_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_imports" ADD CONSTRAINT "data_imports_created_by_fk" FOREIGN KEY ("vendor_id","created_by") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_certificates" ADD CONSTRAINT "domain_certificates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_plan_prices" ADD CONSTRAINT "cloud_plan_prices_plan_id_cloud_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."cloud_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_plan_versions" ADD CONSTRAINT "cloud_plan_versions_plan_id_cloud_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."cloud_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_plan_versions" ADD CONSTRAINT "cloud_plan_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_plan_changes" ADD CONSTRAINT "vendor_plan_changes_from_plan_id_cloud_plans_id_fk" FOREIGN KEY ("from_plan_id") REFERENCES "public"."cloud_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_plan_changes" ADD CONSTRAINT "vendor_plan_changes_to_plan_id_cloud_plans_id_fk" FOREIGN KEY ("to_plan_id") REFERENCES "public"."cloud_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_plan_changes" ADD CONSTRAINT "vendor_plan_changes_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_plans" ADD CONSTRAINT "vendor_plans_plan_id_cloud_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."cloud_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_plans" ADD CONSTRAINT "vendor_plans_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "active_license_snapshots" ADD CONSTRAINT "active_license_snapshots_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "active_license_snapshots" ADD CONSTRAINT "active_license_snapshots_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_operator_user_id_users_id_fk" FOREIGN KEY ("operator_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_approved_by_fk" FOREIGN KEY ("vendor_id","approved_by") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_suspensions" ADD CONSTRAINT "vendor_suspensions_suspended_by_users_id_fk" FOREIGN KEY ("suspended_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_suspensions" ADD CONSTRAINT "vendor_suspensions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_resellers_fk" FOREIGN KEY ("vendor_id","reseller_product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_api_keys_fk" FOREIGN KEY ("vendor_id","mode","api_key_id") REFERENCES "public"."api_keys"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_listen_secrets" ADD CONSTRAINT "dev_listen_secrets_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_listen_sessions" ADD CONSTRAINT "dev_listen_sessions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_listen_sessions" ADD CONSTRAINT "dev_listen_sessions_resellers_fk" FOREIGN KEY ("vendor_id","reseller_product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_listen_sessions" ADD CONSTRAINT "dev_listen_sessions_api_keys_fk" FOREIGN KEY ("vendor_id","mode","api_key_id") REFERENCES "public"."api_keys"("vendor_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_senders" ADD CONSTRAINT "email_senders_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backup_copies" ADD CONSTRAINT "instance_backup_copies_instance_backup_id_instance_backups_id_fk" FOREIGN KEY ("instance_backup_id") REFERENCES "public"."instance_backups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backup_copies" ADD CONSTRAINT "instance_backup_copies_storage_destination_id_storage_destinations_id_fk" FOREIGN KEY ("storage_destination_id") REFERENCES "public"."storage_destinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backup_destinations" ADD CONSTRAINT "instance_backup_destinations_storage_destination_id_storage_destinations_id_fk" FOREIGN KEY ("storage_destination_id") REFERENCES "public"."storage_destinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backups" ADD CONSTRAINT "instance_backups_instance_recovery_key_id_instance_recovery_keys_id_fk" FOREIGN KEY ("instance_recovery_key_id") REFERENCES "public"."instance_recovery_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backups" ADD CONSTRAINT "instance_backups_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" ADD CONSTRAINT "instance_recovery_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_restores" ADD CONSTRAINT "instance_restores_trust_reviewed_by_users_id_fk" FOREIGN KEY ("trust_reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_updates" ADD CONSTRAINT "instance_updates_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_resellers_fk" FOREIGN KEY ("vendor_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_store_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","store_plan_id") REFERENCES "public"."store_plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_commercial" ADD CONSTRAINT "license_commercial_payment_providers_fk" FOREIGN KEY ("vendor_id","mode","provider_id") REFERENCES "public"."payment_providers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_bulk_operations" ADD CONSTRAINT "license_bulk_operations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_bulk_operations" ADD CONSTRAINT "license_bulk_operations_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_bulk_operations" ADD CONSTRAINT "license_bulk_operations_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_bulk_operations" ADD CONSTRAINT "license_bulk_operations_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_documents" ADD CONSTRAINT "license_documents_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_documents" ADD CONSTRAINT "license_documents_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_documents" ADD CONSTRAINT "license_documents_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_documents" ADD CONSTRAINT "license_documents_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_documents" ADD CONSTRAINT "license_documents_activations_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id","activation_id") REFERENCES "public"."activations"("vendor_id","product_id","mode","license_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_keys" ADD CONSTRAINT "license_keys_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_keys" ADD CONSTRAINT "license_keys_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_keys" ADD CONSTRAINT "license_keys_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_keys" ADD CONSTRAINT "license_keys_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_overrides" ADD CONSTRAINT "license_overrides_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_overrides" ADD CONSTRAINT "license_overrides_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_overrides" ADD CONSTRAINT "license_overrides_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_overrides" ADD CONSTRAINT "license_overrides_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_scope","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","reseller_scope","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_customers_fk" FOREIGN KEY ("vendor_id","mode","reseller_scope","customer_id") REFERENCES "public"."customers"("vendor_id","mode","reseller_scope","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_alert_rules" ADD CONSTRAINT "usage_alert_rules_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_alert_rules" ADD CONSTRAINT "usage_alert_rules_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_alert_rules" ADD CONSTRAINT "usage_alert_rules_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_meters" ADD CONSTRAINT "usage_meters_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_meters" ADD CONSTRAINT "usage_meters_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_meters" ADD CONSTRAINT "usage_meters_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_memberships_fk" FOREIGN KEY ("vendor_id","vendor_member") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_reseller_members_fk" FOREIGN KEY ("vendor_id","reseller_id","user_id") REFERENCES "public"."reseller_members"("vendor_id","reseller_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notification_events_fk" FOREIGN KEY ("vendor_id","notification_event_id") REFERENCES "public"."notification_events"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_memberships_fk" FOREIGN KEY ("vendor_id","vendor_member") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_reseller_members_fk" FOREIGN KEY ("vendor_id","reseller_id","user_id") REFERENCES "public"."reseller_members"("vendor_id","reseller_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_memberships_fk" FOREIGN KEY ("vendor_id","vendor_member") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_reseller_members_fk" FOREIGN KEY ("vendor_id","reseller_id","user_id") REFERENCES "public"."reseller_members"("vendor_id","reseller_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_notification_events_fk" FOREIGN KEY ("vendor_id","notification_event_id") REFERENCES "public"."notification_events"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "first_verify_metrics" ADD CONSTRAINT "first_verify_metrics_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_memberships_fk" FOREIGN KEY ("vendor_id","user_id") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_store_customers_fk" FOREIGN KEY ("vendor_id","mode","store_customer_id") REFERENCES "public"."store_customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_sold_reseller_fk" FOREIGN KEY ("vendor_id","product_id","mode","sold_reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_store_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","store_plan_id") REFERENCES "public"."store_plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_payment_providers_fk" FOREIGN KEY ("vendor_id","mode","provider_id") REFERENCES "public"."payment_providers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkeys" ADD CONSTRAINT "passkeys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_contacts_fk" FOREIGN KEY ("vendor_id","mode","contact_id") REFERENCES "public"."contacts"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_orders_fk" FOREIGN KEY ("vendor_id","product_id","mode","order_id") REFERENCES "public"."orders"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_tokens" ADD CONSTRAINT "platform_tokens_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_store_customers_fk" FOREIGN KEY ("vendor_id","mode","store_customer_id") REFERENCES "public"."store_customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_offline_uploads" ADD CONSTRAINT "portal_offline_uploads_offline_requests_fk" FOREIGN KEY ("vendor_id","product_id","mode","offline_request_id") REFERENCES "public"."offline_requests"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_issuer_keys_fk" FOREIGN KEY ("vendor_id","product_id","mode","active_issuer_kid") REFERENCES "public"."issuer_keys"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "request_logs" ADD CONSTRAINT "request_logs_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_logs" ADD CONSTRAINT "request_logs_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_exchange" ADD CONSTRAINT "reseller_exchange_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_exchange" ADD CONSTRAINT "reseller_exchange_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_exchange" ADD CONSTRAINT "reseller_exchange_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_contacts" ADD CONSTRAINT "sales_contacts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_contacts" ADD CONSTRAINT "sales_contacts_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_contacts" ADD CONSTRAINT "sales_contacts_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "setting_changes" ADD CONSTRAINT "setting_changes_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_settings" ADD CONSTRAINT "vendor_settings_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "store_magic_links" ADD CONSTRAINT "store_magic_links_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_cancellations" ADD CONSTRAINT "stripe_cancellations_orders_fk" FOREIGN KEY ("vendor_id","product_id","mode","order_id") REFERENCES "public"."orders"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_stripe_connections_fk" FOREIGN KEY ("vendor_id","mode","stripe_connection_id") REFERENCES "public"."stripe_connections"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_overrides" ADD CONSTRAINT "text_overrides_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_overrides" ADD CONSTRAINT "text_overrides_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_abuse_signals" ADD CONSTRAINT "trial_abuse_signals_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_abuse_signals" ADD CONSTRAINT "trial_abuse_signals_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_abuse_signals" ADD CONSTRAINT "trial_abuse_signals_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_claims" ADD CONSTRAINT "trial_claims_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_claims" ADD CONSTRAINT "trial_claims_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_claims" ADD CONSTRAINT "trial_claims_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_claims" ADD CONSTRAINT "trial_claims_trials_fk" FOREIGN KEY ("vendor_id","product_id","mode","trial_id") REFERENCES "public"."trials"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_requests" ADD CONSTRAINT "trial_requests_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_requests" ADD CONSTRAINT "trial_requests_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trial_requests" ADD CONSTRAINT "trial_requests_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_store_customers_fk" FOREIGN KEY ("vendor_id","mode","store_customer_id") REFERENCES "public"."store_customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_issuer_keys_fk" FOREIGN KEY ("vendor_id","product_id","mode","kid") REFERENCES "public"."issuer_keys"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_keys" ADD CONSTRAINT "issuer_keys_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_keys" ADD CONSTRAINT "issuer_keys_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_keys" ADD CONSTRAINT "issuer_keys_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_keys" ADD CONSTRAINT "issuer_keys_kms_keys_fk" FOREIGN KEY ("vendor_id","kms_key_id") REFERENCES "public"."kms_keys"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revocation_lists" ADD CONSTRAINT "revocation_lists_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revocation_lists" ADD CONSTRAINT "revocation_lists_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revocation_lists" ADD CONSTRAINT "revocation_lists_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revocation_lists" ADD CONSTRAINT "revocation_lists_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revoked_issuers" ADD CONSTRAINT "revoked_issuers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revoked_issuers" ADD CONSTRAINT "revoked_issuers_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revoked_issuers" ADD CONSTRAINT "revoked_issuers_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revoked_issuers" ADD CONSTRAINT "revoked_issuers_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_kms_keys_fk" FOREIGN KEY ("vendor_id","kms_key_id") REFERENCES "public"."kms_keys"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "two_factors" ADD CONSTRAINT "two_factors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_peaks" ADD CONSTRAINT "usage_daily_peaks_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_peaks" ADD CONSTRAINT "usage_daily_peaks_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_peaks" ADD CONSTRAINT "usage_daily_peaks_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "usage_reports" ADD CONSTRAINT "usage_reports_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_reports" ADD CONSTRAINT "usage_reports_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_reports" ADD CONSTRAINT "usage_reports_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_rollup_cursors" ADD CONSTRAINT "usage_rollup_cursors_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_change_requests" ADD CONSTRAINT "email_change_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_change_requests" ADD CONSTRAINT "email_change_requests_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_kek" ADD CONSTRAINT "vendor_kek_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhooks_fk" FOREIGN KEY ("vendor_id","mode","webhook_id") REFERENCES "public"."webhooks"("vendor_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_dev_listen_sessions_fk" FOREIGN KEY ("vendor_id","mode","listen_session_id") REFERENCES "public"."dev_listen_sessions"("vendor_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_resellers_fk" FOREIGN KEY ("vendor_id","reseller_product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airgap_batches" ADD CONSTRAINT "airgap_batches_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airgap_batches" ADD CONSTRAINT "airgap_batches_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airgap_batches" ADD CONSTRAINT "airgap_batches_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airgap_batches" ADD CONSTRAINT "airgap_batches_relays_fk" FOREIGN KEY ("vendor_id","product_id","mode","relay_id") REFERENCES "public"."relays"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relays" ADD CONSTRAINT "relays_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relays" ADD CONSTRAINT "relays_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relays" ADD CONSTRAINT "relays_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_chain" ADD CONSTRAINT "audit_chain_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_export_parts" ADD CONSTRAINT "audit_export_parts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_export_parts" ADD CONSTRAINT "audit_export_parts_audit_exports_fk" FOREIGN KEY ("vendor_id","audit_export_id") REFERENCES "public"."audit_exports"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_exports" ADD CONSTRAINT "audit_exports_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_settings" ADD CONSTRAINT "audit_settings_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_assignments" ADD CONSTRAINT "brand_assignments_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_assignments" ADD CONSTRAINT "brand_assignments_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_assignments" ADD CONSTRAINT "brand_assignments_brands_fk" FOREIGN KEY ("vendor_id","brand_id") REFERENCES "public"."brands"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_assets" ADD CONSTRAINT "distribution_brand_assets_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_assets" ADD CONSTRAINT "distribution_brand_assets_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_assets" ADD CONSTRAINT "distribution_brand_assets_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_assets" ADD CONSTRAINT "distribution_brand_assets_distribution_brands_fk" FOREIGN KEY ("vendor_id","product_id","mode","distribution_brand_id") REFERENCES "public"."distribution_brands"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_schemas" ADD CONSTRAINT "distribution_brand_schemas_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_schemas" ADD CONSTRAINT "distribution_brand_schemas_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_versions" ADD CONSTRAINT "distribution_brand_versions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_versions" ADD CONSTRAINT "distribution_brand_versions_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_versions" ADD CONSTRAINT "distribution_brand_versions_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_versions" ADD CONSTRAINT "distribution_brand_versions_distribution_brands_fk" FOREIGN KEY ("vendor_id","product_id","mode","distribution_brand_id") REFERENCES "public"."distribution_brands"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brand_versions" ADD CONSTRAINT "distribution_brand_versions_distribution_brand_schemas_fk" FOREIGN KEY ("vendor_id","product_id","schema_version") REFERENCES "public"."distribution_brand_schemas"("vendor_id","product_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brands" ADD CONSTRAINT "distribution_brands_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brands" ADD CONSTRAINT "distribution_brands_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brands" ADD CONSTRAINT "distribution_brands_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_brands" ADD CONSTRAINT "distribution_brands_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_distribution_issuers_fk" FOREIGN KEY ("vendor_id","product_id","mode","kid") REFERENCES "public"."distribution_issuers"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuers" ADD CONSTRAINT "distribution_issuers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuers" ADD CONSTRAINT "distribution_issuers_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuers" ADD CONSTRAINT "distribution_issuers_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuers" ADD CONSTRAINT "distribution_issuers_kms_keys_fk" FOREIGN KEY ("vendor_id","kms_key_id") REFERENCES "public"."kms_keys"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_reports" ADD CONSTRAINT "emission_reports_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_reports" ADD CONSTRAINT "emission_reports_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_reports" ADD CONSTRAINT "emission_reports_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_reports" ADD CONSTRAINT "emission_reports_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floating_leases" ADD CONSTRAINT "floating_leases_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floating_leases" ADD CONSTRAINT "floating_leases_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floating_leases" ADD CONSTRAINT "floating_leases_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floating_leases" ADD CONSTRAINT "floating_leases_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floating_leases" ADD CONSTRAINT "floating_leases_activations_fk" FOREIGN KEY ("vendor_id","product_id","mode","activation_id") REFERENCES "public"."activations"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kms_keys" ADD CONSTRAINT "kms_keys_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_runs" ADD CONSTRAINT "report_runs_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_reseller_issuers_fk" FOREIGN KEY ("vendor_id","product_id","mode","kid") REFERENCES "public"."reseller_issuers"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_kms_keys_fk" FOREIGN KEY ("vendor_id","kms_key_id") REFERENCES "public"."kms_keys"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_members" ADD CONSTRAINT "reseller_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_members" ADD CONSTRAINT "reseller_members_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_members" ADD CONSTRAINT "reseller_members_resellers_fk" FOREIGN KEY ("vendor_id","reseller_id") REFERENCES "public"."resellers"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_role_grants" ADD CONSTRAINT "product_role_grants_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_role_grants" ADD CONSTRAINT "product_role_grants_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_role_grants" ADD CONSTRAINT "product_role_grants_role_definitions_fk" FOREIGN KEY ("vendor_id","custom_role_id") REFERENCES "public"."role_definitions"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_definitions" ADD CONSTRAINT "role_definitions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_group_mappings" ADD CONSTRAINT "scim_group_mappings_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_group_mappings" ADD CONSTRAINT "scim_group_mappings_scim_groups_fk" FOREIGN KEY ("vendor_id","scim_group_id") REFERENCES "public"."scim_groups"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_group_mappings" ADD CONSTRAINT "scim_group_mappings_role_definitions_fk" FOREIGN KEY ("vendor_id","custom_role_id") REFERENCES "public"."role_definitions"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_group_members" ADD CONSTRAINT "scim_group_members_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_group_members" ADD CONSTRAINT "scim_group_members_scim_groups_fk" FOREIGN KEY ("vendor_id","scim_group_id") REFERENCES "public"."scim_groups"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_group_members" ADD CONSTRAINT "scim_group_members_memberships_fk" FOREIGN KEY ("vendor_id","user_id") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_groups" ADD CONSTRAINT "scim_groups_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_groups" ADD CONSTRAINT "scim_groups_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_tokens" ADD CONSTRAINT "scim_tokens_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_tokens" ADD CONSTRAINT "scim_tokens_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_users" ADD CONSTRAINT "scim_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_users" ADD CONSTRAINT "scim_users_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_users" ADD CONSTRAINT "scim_users_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "siem_destinations" ADD CONSTRAINT "siem_destinations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_auth_requests" ADD CONSTRAINT "sso_auth_requests_link_user_id_users_id_fk" FOREIGN KEY ("link_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_auth_requests" ADD CONSTRAINT "sso_auth_requests_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_auth_requests" ADD CONSTRAINT "sso_auth_requests_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_connection_domains" ADD CONSTRAINT "sso_connection_domains_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_connection_domains" ADD CONSTRAINT "sso_connection_domains_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_connection_domains" ADD CONSTRAINT "sso_connection_domains_domains_fk" FOREIGN KEY ("vendor_id","domain_id") REFERENCES "public"."domains"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_connections" ADD CONSTRAINT "sso_connections_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_identities" ADD CONSTRAINT "sso_identities_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_identities" ADD CONSTRAINT "sso_identities_sso_connections_fk" FOREIGN KEY ("vendor_id","sso_connection_id") REFERENCES "public"."sso_connections"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_identities" ADD CONSTRAINT "sso_identities_memberships_fk" FOREIGN KEY ("vendor_id","user_id") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activation_links_license" ON "activation_links" USING btree ("vendor_id","product_id","mode","license_id");--> statement-breakpoint
CREATE UNIQUE INDEX "activations_one_live_per_instance" ON "activations" USING btree ("vendor_id","product_id","mode","license_id","instance_jkt") WHERE "activations"."status" <> 'deactivated';--> statement-breakpoint
CREATE INDEX "activations_live_last_seen" ON "activations" USING btree ("vendor_id","last_seen_at") WHERE "activations"."mode" = 'live' and "activations"."status" = 'active';--> statement-breakpoint
CREATE INDEX "activations_vendor_mode_first_seen" ON "activations" USING btree ("vendor_id","mode",date_trunc('milliseconds', "first_seen_at" at time zone 'UTC'),"id");--> statement-breakpoint
CREATE INDEX "activations_license_instance" ON "activations" USING btree ("license_id","instance_jkt","deactivated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "instance_challenges_expires_at" ON "instance_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "offline_requests_request_hash" ON "offline_requests" USING btree ("vendor_id","product_id","mode","request_hash");--> statement-breakpoint
CREATE INDEX "api_keys_vendor_id_mode" ON "api_keys" USING btree ("vendor_id","mode");--> statement-breakpoint
CREATE INDEX "artifact_downloads_license_window" ON "artifact_downloads" USING btree ("vendor_id","product_id","mode","license_id","created_at");--> statement-breakpoint
CREATE INDEX "artifact_downloads_created" ON "artifact_downloads" USING btree ("vendor_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_files_variant" ON "artifact_files" USING btree ("artifact_id","platform","reseller_scope");--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_files_storage_key" ON "artifact_files" USING btree ("vendor_id","storage","storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_release" ON "artifacts" USING btree ("vendor_id","product_id","mode","channel","slug","version");--> statement-breakpoint
CREATE INDEX "artifacts_listing" ON "artifacts" USING btree ("vendor_id","product_id","mode","channel","slug");--> statement-breakpoint
CREATE INDEX "artifacts_manifest_due" ON "artifacts" USING btree ("status","manifest_renew_at");--> statement-breakpoint
CREATE UNIQUE INDEX "brand_domains_held_host" ON "brand_domains" USING btree ("host") WHERE "brand_domains"."status" in ('verified', 'failing');--> statement-breakpoint
CREATE INDEX "brand_domains_host" ON "brand_domains" USING btree ("host");--> statement-breakpoint
CREATE UNIQUE INDEX "brands_one_default" ON "brands" USING btree ("vendor_id") WHERE "brands"."default" and "brands"."reseller_id" is null;--> statement-breakpoint
CREATE INDEX "break_glass_user_id" ON "break_glass" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_integrations_vendor_id_mode_name" ON "chat_integrations" USING btree ("vendor_id","mode","name");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_messages_chat_integration_id_event_id" ON "chat_messages" USING btree ("chat_integration_id","notification_event_id");--> statement-breakpoint
CREATE INDEX "chat_messages_pending" ON "chat_messages" USING btree ("next_attempt_at") WHERE "chat_messages"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "chat_messages_created" ON "chat_messages" USING btree ("vendor_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cli_logins_pending_user_code" ON "cli_logins" USING btree ("user_code") WHERE "cli_logins"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "cli_logins_expires_at" ON "cli_logins" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "cli_logins_vendor_id" ON "cli_logins" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "cli_logins_cli_session_id" ON "cli_logins" USING btree ("cli_session_id");--> statement-breakpoint
CREATE INDEX "platform_stripe_events_received_at" ON "platform_stripe_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "vendor_subscriptions_plan_id" ON "vendor_subscriptions" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "data_exports_vendor_created" ON "data_exports" USING btree ("vendor_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "data_exports_one_running" ON "data_exports" USING btree ("vendor_id") WHERE "data_exports"."status" in ('pending', 'running');--> statement-breakpoint
CREATE INDEX "data_imports_vendor_created" ON "data_imports" USING btree ("vendor_id","created_at");--> statement-breakpoint
CREATE INDEX "acme_issuances_domain_at" ON "acme_issuances" USING btree ("registered_domain","at");--> statement-breakpoint
CREATE UNIQUE INDEX "domain_certificates_live_host" ON "domain_certificates" USING btree ("host") WHERE "domain_certificates"."status" in ('pending', 'active');--> statement-breakpoint
CREATE INDEX "domain_certificates_status_retry" ON "domain_certificates" USING btree ("status","retry_after");--> statement-breakpoint
CREATE INDEX "cloud_plan_versions_plan_id" ON "cloud_plan_versions" USING btree ("plan_id","effective_from");--> statement-breakpoint
CREATE INDEX "vendor_plan_changes_vendor_at" ON "vendor_plan_changes" USING btree ("vendor_id","at");--> statement-breakpoint
CREATE INDEX "vendor_plans_plan_id" ON "vendor_plans" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "support_access_grants_vendor_requested" ON "support_access_grants" USING btree ("vendor_id","requested_at");--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_customer_email" ON "contacts" USING btree ("vendor_id","mode","customer_id",lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "customers_scope_external_ref" ON "customers" USING btree ("vendor_id","mode","reseller_scope","external_ref") WHERE "customers"."external_ref" is not null;--> statement-breakpoint
CREATE INDEX "dev_listen_sessions_open" ON "dev_listen_sessions" USING btree ("vendor_id","mode") WHERE "dev_listen_sessions"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "domains_hostname" ON "domains" USING btree ("hostname");--> statement-breakpoint
CREATE INDEX "email_outbox_pending" ON "email_outbox" USING btree ("next_attempt_at") WHERE "email_outbox"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "email_outbox_held_quota" ON "email_outbox" USING btree ("vendor_id","created_at") WHERE "email_outbox"."status" = 'held_quota';--> statement-breakpoint
CREATE INDEX "events_vendor_at" ON "events" USING btree ("vendor_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "events_vendor_at_ms" ON "events" USING btree ("vendor_id",date_trunc('milliseconds', "at" at time zone 'UTC'),"id");--> statement-breakpoint
CREATE INDEX "events_vendor_request" ON "events" USING btree ("vendor_id","request_id");--> statement-breakpoint
CREATE INDEX "events_vendor_license_at" ON "events" USING btree ("vendor_id","license_id","at");--> statement-breakpoint
CREATE INDEX "events_vendor_reseller_at_ms" ON "events" USING btree ("vendor_id","reseller_id",date_trunc('milliseconds', "at" at time zone 'UTC'),"id") WHERE "events"."reseller_id" is not null;--> statement-breakpoint
CREATE INDEX "events_data_gin" ON "events" USING gin ("data" jsonb_path_ops);--> statement-breakpoint
CREATE INDEX "idempotency_keys_created_at" ON "idempotency_keys" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "instance_backup_copies_storage_destination_id" ON "instance_backup_copies" USING btree ("storage_destination_id");--> statement-breakpoint
CREATE UNIQUE INDEX "instance_backups_one_active" ON "instance_backups" USING btree ((true)) WHERE "instance_backups"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "instance_backups_queued_at" ON "instance_backups" USING btree ("queued_at");--> statement-breakpoint
CREATE UNIQUE INDEX "instance_recovery_keys_one_active" ON "instance_recovery_keys" USING btree ((true)) WHERE "instance_recovery_keys"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "instance_restores_one_pending_review" ON "instance_restores" USING btree ((true)) WHERE "instance_restores"."trust_reviewed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "instance_updates_one_open" ON "instance_updates" USING btree ((true)) WHERE "instance_updates"."status" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "instance_updates_console_key" ON "instance_updates" USING btree ("console_key");--> statement-breakpoint
CREATE INDEX "instance_updates_created_at" ON "instance_updates" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "instance_kek_one_active" ON "instance_kek" USING btree ("status") WHERE "instance_kek"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_one_pending_per_email" ON "invitations" USING btree ("vendor_id",lower("email"),coalesce("reseller_id", '')) WHERE "invitations"."accepted_at" is null and "invitations"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "invitations_pending_expires_at" ON "invitations" USING btree ("expires_at") WHERE "invitations"."accepted_at" is null;--> statement-breakpoint
CREATE INDEX "license_bulk_operations_queue" ON "license_bulk_operations" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "license_bulk_operations_vendor" ON "license_bulk_operations" USING btree ("vendor_id","mode","created_at");--> statement-breakpoint
CREATE INDEX "license_documents_live_iat" ON "license_documents" USING btree ("vendor_id","iat","license_id") WHERE "license_documents"."mode" = 'live';--> statement-breakpoint
CREATE INDEX "license_documents_license_id" ON "license_documents" USING btree ("license_id","iat");--> statement-breakpoint
CREATE UNIQUE INDEX "license_keys_one_current" ON "license_keys" USING btree ("license_id") WHERE "license_keys"."status" = 'current';--> statement-breakpoint
CREATE INDEX "licenses_vendor_mode_created" ON "licenses" USING btree ("vendor_id","mode",date_trunc('milliseconds', "created_at" at time zone 'UTC'),"id");--> statement-breakpoint
CREATE INDEX "licenses_vendor_mode_customer" ON "licenses" USING btree ("vendor_id","mode","customer_id");--> statement-breakpoint
CREATE INDEX "licenses_vendor_product_mode_status" ON "licenses" USING btree ("vendor_id","product_id","mode","status");--> statement-breakpoint
CREATE INDEX "licenses_status_contract" ON "licenses" USING btree ("status","contract_ends_at");--> statement-breakpoint
CREATE INDEX "memberships_user_id" ON "memberships" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_meters_live_key" ON "usage_meters" USING btree ("vendor_id","product_id","mode","key") WHERE "usage_meters"."status" in ('active', 'archiving');--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_event_id_user_id" ON "notification_deliveries" USING btree ("notification_event_id","user_id");--> statement-breakpoint
CREATE INDEX "notification_deliveries_pending_by_user" ON "notification_deliveries" USING btree ("user_id","send_after") WHERE "notification_deliveries"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "notification_events_vendor_id_dedupe_key" ON "notification_events" USING btree ("vendor_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "notification_events_pending_fanout" ON "notification_events" USING btree ("occurred_at") WHERE "notification_events"."fanned_out_at" is null;--> statement-breakpoint
CREATE INDEX "notification_preferences_vendor_id_event_type" ON "notification_preferences" USING btree ("vendor_id","event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_user_id_event_id" ON "notifications" USING btree ("user_id","notification_event_id");--> statement-breakpoint
CREATE INDEX "notifications_user_id_created_at" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_unread_by_user" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "onboarding_progress_vendor_user" ON "onboarding_progress" USING btree ("vendor_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_stripe_payment_intent_id" ON "orders" USING btree ("stripe_payment_intent_id") WHERE "orders"."stripe_payment_intent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_external_purchase" ON "orders" USING btree ("provider_id","external_purchase_ref") WHERE "orders"."provider_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_one_pending_per_license" ON "orders" USING btree ("vendor_id","product_id","mode","license_id") WHERE "orders"."status" = 'pending' and "orders"."license_id" is not null;--> statement-breakpoint
CREATE INDEX "orders_vendor_mode_customer" ON "orders" USING btree ("vendor_id","mode","customer_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_status_created" ON "orders" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "passkeys_user_id" ON "passkeys" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "plans_floating" ON "plans" USING btree ("vendor_id") WHERE "plans"."licensing_model" = 'floating';--> statement-breakpoint
CREATE INDEX "platform_tokens_created_by" ON "platform_tokens" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "product_hosts_serving_host" ON "product_hosts" USING btree ("host") WHERE "product_hosts"."verified_at" is not null or "product_hosts"."alias_until" is not null;--> statement-breakpoint
CREATE INDEX "payment_providers_vendor_mode" ON "payment_providers" USING btree ("vendor_id","mode","connected_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_events_provider_event" ON "provider_events" USING btree ("provider_id","event_id");--> statement-breakpoint
CREATE INDEX "provider_events_provider_received" ON "provider_events" USING btree ("provider_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_mappings_external_ref" ON "provider_mappings" USING btree ("provider_id","external_ref");--> statement-breakpoint
CREATE INDEX "provider_mappings_product" ON "provider_mappings" USING btree ("vendor_id","product_id","mode","provider_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_subscriptions_external" ON "provider_subscriptions" USING btree ("provider_id","external_subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_subscriptions_one_live_per_license" ON "provider_subscriptions" USING btree ("vendor_id","product_id","mode","license_id") WHERE "provider_subscriptions"."status" <> 'canceled';--> statement-breakpoint
CREATE INDEX "provider_subscriptions_provider" ON "provider_subscriptions" USING btree ("provider_id","status");--> statement-breakpoint
CREATE INDEX "request_logs_vendor_mode_at" ON "request_logs" USING btree ("vendor_id","mode","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "request_logs_vendor_mode_at_ms" ON "request_logs" USING btree ("vendor_id","mode",date_trunc('milliseconds', "at" at time zone 'UTC'),"id");--> statement-breakpoint
CREATE INDEX "request_logs_vendor_request" ON "request_logs" USING btree ("vendor_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resellers_exchange_token_hash" ON "resellers" USING btree ("exchange_token_hash") WHERE "resellers"."exchange_token_hash" is not null;--> statement-breakpoint
CREATE INDEX "resellers_renewal_requested" ON "resellers" USING btree ("renewal_requested_at") WHERE "resellers"."renewal_requested_at" is not null;--> statement-breakpoint
CREATE INDEX "sales_contacts_vendor_status" ON "sales_contacts" USING btree ("vendor_id","mode","status","created_at");--> statement-breakpoint
CREATE INDEX "sessions_user_id" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_vendor_id" ON "sessions" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "sessions_sso_connection_id" ON "sessions" USING btree ("sso_connection_id");--> statement-breakpoint
CREATE INDEX "setting_changes_vendor_id_at" ON "setting_changes" USING btree ("vendor_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "simulator_runs_one_open" ON "simulator_runs" USING btree ("vendor_id") WHERE "simulator_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "simulator_runs_queue" ON "simulator_runs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "simulator_runs_vendor" ON "simulator_runs" USING btree ("vendor_id","mode","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "storage_destinations_one_default" ON "storage_destinations" USING btree ("is_default") WHERE "storage_destinations"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "prices_live_plan" ON "prices" USING btree ("vendor_id","product_id","mode","plan_id") WHERE "prices"."kind" = 'plan' and "prices"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "prices_live_feature" ON "prices" USING btree ("vendor_id","product_id","mode","feature_key") WHERE "prices"."kind" = 'feature' and "prices"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "support_levels_live_key" ON "support_levels" USING btree ("vendor_id","product_id","mode","key") WHERE "support_levels"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "store_customers_email" ON "store_customers" USING btree ("vendor_id","mode",lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "store_customers_google_sub" ON "store_customers" USING btree ("vendor_id","mode","google_sub") WHERE "store_customers"."google_sub" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "store_customers_github_id" ON "store_customers" USING btree ("vendor_id","mode","github_id") WHERE "store_customers"."github_id" is not null;--> statement-breakpoint
CREATE INDEX "store_magic_links_expires" ON "store_magic_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "store_sessions_store_customer" ON "store_sessions" USING btree ("vendor_id","mode","store_customer_id");--> statement-breakpoint
CREATE INDEX "store_sessions_expires" ON "store_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "stripe_connections_test_account" ON "stripe_connections" USING btree ("vendor_id","account_id") WHERE not "stripe_connections"."livemode" and "stripe_connections"."status" = 'active' and "stripe_connections"."reseller_id" is null;--> statement-breakpoint
CREATE INDEX "stripe_cancellations_due" ON "stripe_cancellations" USING btree ("retry_at","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_stripe_subscription_id" ON "subscriptions" USING btree ("stripe_subscription_id");--> statement-breakpoint
CREATE INDEX "subscriptions_sync_requested" ON "subscriptions" USING btree ("sync_retry_at","sync_requested_at") WHERE "subscriptions"."sync_requested_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_live_per_license" ON "subscriptions" USING btree ("license_id","kind") WHERE "subscriptions"."status" in ('active', 'past_due', 'trialing');--> statement-breakpoint
CREATE INDEX "test_data_purges_open" ON "test_data_purges" USING btree ("created_at") WHERE "test_data_purges"."status" in ('pending', 'running');--> statement-breakpoint
CREATE INDEX "trial_requests_expires_at" ON "trial_requests" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "trials_instance_jkt" ON "trials" USING btree ("vendor_id","product_id","mode","instance_jkt") WHERE "trials"."instance_jkt" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "trials_nonce_hash" ON "trials" USING btree ("nonce_hash") WHERE "trials"."nonce_hash" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "trials_request_id_hash" ON "trials" USING btree ("request_id_hash") WHERE "trials"."request_id_hash" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "issuer_certificates_one_scheduled" ON "issuer_certificates" USING btree ("vendor_id","product_id","mode","kid") WHERE "issuer_certificates"."scheduled";--> statement-breakpoint
CREATE UNIQUE INDEX "issuer_keys_one_active" ON "issuer_keys" USING btree ("vendor_id","product_id","mode") WHERE "issuer_keys"."status" = 'active';--> statement-breakpoint
CREATE INDEX "usage_daily_peaks_vendor_mode_day" ON "usage_daily_peaks" USING btree ("vendor_id","mode","day");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_invoice_items_one_charge" ON "usage_invoice_items" USING btree ("usage_period_id") WHERE "usage_invoice_items"."kind" in ('renewal_draft', 'separate_invoice', 'final');--> statement-breakpoint
CREATE INDEX "usage_invoice_items_period" ON "usage_invoice_items" USING btree ("usage_period_id");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_periods_one_open" ON "usage_periods" USING btree ("license_id","meter_id") WHERE "usage_periods"."status" = 'open';--> statement-breakpoint
CREATE INDEX "usage_periods_vendor_status_ends" ON "usage_periods" USING btree ("vendor_id","status","ends_at");--> statement-breakpoint
CREATE INDEX "usage_periods_subscription" ON "usage_periods" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "usage_reports_activation_reported_at" ON "usage_reports" USING btree ("activation_id","reported_at");--> statement-breakpoint
CREATE INDEX "usage_reports_vendor_received_at" ON "usage_reports" USING btree ("vendor_id","received_at");--> statement-breakpoint
CREATE INDEX "accounts_user_id" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_provider_account" ON "accounts" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "email_change_requests_user_id" ON "email_change_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "users_unverified_updated_at" ON "users" USING btree ("updated_at") WHERE not "users"."email_verified";--> statement-breakpoint
CREATE INDEX "verifications_identifier" ON "verifications" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_kek_one_active" ON "vendor_kek" USING btree ("vendor_id") WHERE "vendor_kek"."status" = 'active';--> statement-breakpoint
CREATE INDEX "webhook_deliveries_pending" ON "webhook_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_webhook" ON "webhook_deliveries" USING btree ("webhook_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "webhook_deliveries_created" ON "webhook_deliveries" USING btree ("vendor_id","created_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_listen" ON "webhook_deliveries" USING btree ("listen_session_id","created_at") WHERE "webhook_deliveries"."listen_session_id" is not null;--> statement-breakpoint
CREATE INDEX "webhooks_active_vendor_mode" ON "webhooks" USING btree ("vendor_id","mode") WHERE "webhooks"."active";--> statement-breakpoint
CREATE UNIQUE INDEX "emission_reports_one_valid" ON "emission_reports" USING btree ("reseller_id","period") WHERE "emission_reports"."status" = 'valid';--> statement-breakpoint
CREATE INDEX "floating_leases_pool" ON "floating_leases" USING btree ("license_id","expires_at") WHERE "floating_leases"."released_at" is null;--> statement-breakpoint
CREATE INDEX "floating_leases_activation" ON "floating_leases" USING btree ("activation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kms_keys_vendor_kid" ON "kms_keys" USING btree ("vendor_id","kid");--> statement-breakpoint
CREATE INDEX "reseller_issuers_reseller" ON "reseller_issuers" USING btree ("reseller_id");--> statement-breakpoint
CREATE INDEX "reseller_members_user" ON "reseller_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "role_definitions_vendor_name" ON "role_definitions" USING btree ("vendor_id",lower("name"));--> statement-breakpoint
CREATE INDEX "scim_group_members_user" ON "scim_group_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_groups_connection_name" ON "scim_groups" USING btree ("sso_connection_id",lower("display_name"));--> statement-breakpoint
CREATE UNIQUE INDEX "scim_groups_connection_external" ON "scim_groups" USING btree ("sso_connection_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_users_connection_external" ON "scim_users" USING btree ("sso_connection_id","external_id");--> statement-breakpoint
CREATE INDEX "siem_destinations_due" ON "siem_destinations" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "sso_auth_requests_expires_at" ON "sso_auth_requests" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sso_connection_domains_domain" ON "sso_connection_domains" USING btree ("domain_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sso_identities_connection_user" ON "sso_identities" USING btree ("sso_connection_id","user_id");--> statement-breakpoint
CREATE INDEX "sso_identities_user" ON "sso_identities" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE "events_default" PARTITION OF "events" DEFAULT;
--> statement-breakpoint
CREATE TABLE "usage_reports_default" PARTITION OF "usage_reports" DEFAULT;
--> statement-breakpoint
CREATE TABLE "request_logs_default" PARTITION OF "request_logs" DEFAULT;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "marquekey_ulid"() RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  stamp bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
  random bytea := uuid_send(gen_random_uuid());
  result text := '';
BEGIN
  FOR position IN 1..10 LOOP
    result := substr(alphabet, (stamp % 32)::int + 1, 1) || result;
    stamp := stamp / 32;
  END LOOP;
  FOR position IN 0..15 LOOP
    result := result || substr(alphabet, get_byte(random, position) % 32 + 1, 1);
  END LOOP;
  RETURN result;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "copy_truncate_triggers"(parent text, child text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  trigger_row record;
BEGIN
  FOR trigger_row IN
    SELECT t.tgname::text AS name, t.tgfoid::regproc::text AS function_name
      FROM pg_trigger t
     WHERE t.tgrelid = parent::regclass AND NOT t.tgisinternal AND (t.tgtype & 32) <> 0
  LOOP
    EXECUTE format(
      'CREATE OR REPLACE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION %s()',
      trigger_row.name, child, trigger_row.function_name
    );
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "partition_key_column"(parent regclass) RETURNS text LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  key_column text;
BEGIN
  SELECT a.attname INTO key_column
    FROM pg_partitioned_table p
    JOIN pg_attribute a ON a.attrelid = p.partrelid AND a.attnum = p.partattrs[0]
   WHERE p.partrelid = parent;
  IF key_column IS NULL THEN
    RAISE EXCEPTION '% is not partitioned', parent;
  END IF;
  RETURN key_column;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ensure_month_partitions"(parent text, months_ahead integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  key_column text;
  default_child text := parent || '_default';
  first_month timestamp := date_trunc('month', now() AT TIME ZONE 'UTC');
  lower_bound timestamptz;
  upper_bound timestamptz;
  child text;
  has_rows boolean;
BEGIN
  SELECT a.attname INTO key_column
    FROM pg_partitioned_table p
    JOIN pg_attribute a ON a.attrelid = p.partrelid AND a.attnum = p.partattrs[0]
   WHERE p.partrelid = parent::regclass;
  IF key_column IS NULL THEN
    RAISE EXCEPTION '% is not partitioned', parent;
  END IF;
  FOR step IN 0..months_ahead LOOP
    lower_bound := (first_month + make_interval(months => step)) AT TIME ZONE 'UTC';
    upper_bound := (first_month + make_interval(months => step + 1)) AT TIME ZONE 'UTC';
    child := format('%s_%s', parent, to_char(first_month + make_interval(months => step), 'YYYYMM'));
    CONTINUE WHEN to_regclass(child) IS NOT NULL;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE %I >= $1 AND %I < $2)', default_child, key_column, key_column)
      INTO has_rows USING lower_bound, upper_bound;
    IF has_rows THEN
      EXECUTE format('ALTER TABLE %I DETACH PARTITION %I', parent, default_child);
      EXECUTE format('CREATE TABLE %I (LIKE %I INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', child, parent);
      EXECUTE format(
        'WITH moved AS (DELETE FROM %I WHERE %I >= $1 AND %I < $2 RETURNING *) INSERT INTO %I SELECT * FROM moved',
        default_child, key_column, key_column, child
      ) USING lower_bound, upper_bound;
      EXECUTE format('ALTER TABLE %I ATTACH PARTITION %I FOR VALUES FROM (%L) TO (%L)', parent, child, lower_bound, upper_bound);
      EXECUTE format('ALTER TABLE %I ATTACH PARTITION %I DEFAULT', parent, default_child);
    ELSE
      EXECUTE format('CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)', child, parent, lower_bound, upper_bound);
    END IF;
    PERFORM copy_truncate_triggers(parent, child);
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ensure_month_partitions_at"(parent regclass, months_ahead integer, from_at timestamptz) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  default_name text;
  first_month timestamp := date_trunc('month', from_at AT TIME ZONE 'UTC');
  lower_bound timestamptz;
  upper_bound timestamptz;
  child text;
  has_rows boolean;
BEGIN
  SELECT n.nspname, c.relname INTO schema_name, parent_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = parent;
  default_name := parent_name || '_default';
  FOR step IN 0..months_ahead LOOP
    lower_bound := (first_month + make_interval(months => step)) AT TIME ZONE 'UTC';
    upper_bound := (first_month + make_interval(months => step + 1)) AT TIME ZONE 'UTC';
    child := format('%s_%s', parent_name, to_char(first_month + make_interval(months => step), 'YYYYMM'));
    CONTINUE WHEN to_regclass(format('%I.%I', schema_name, child)) IS NOT NULL;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I >= $1 AND %I < $2)', schema_name, default_name, key_column, key_column)
      INTO has_rows USING lower_bound, upper_bound;
    IF has_rows THEN
      EXECUTE format('ALTER TABLE %I.%I DETACH PARTITION %I.%I', schema_name, parent_name, schema_name, default_name);
      EXECUTE format('CREATE TABLE %I.%I (LIKE %I.%I INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', schema_name, child, schema_name, parent_name);
      EXECUTE format(
        'WITH moved AS (DELETE FROM %I.%I WHERE %I >= $1 AND %I < $2 RETURNING *) INSERT INTO %I.%I SELECT * FROM moved',
        schema_name, default_name, key_column, key_column, schema_name, child
      ) USING lower_bound, upper_bound;
      EXECUTE format('ALTER TABLE %I.%I ATTACH PARTITION %I.%I FOR VALUES FROM (%L) TO (%L)', schema_name, parent_name, schema_name, child, lower_bound, upper_bound);
      EXECUTE format('ALTER TABLE %I.%I ATTACH PARTITION %I.%I DEFAULT', schema_name, parent_name, schema_name, default_name);
    ELSE
      EXECUTE format('CREATE TABLE %I.%I PARTITION OF %I.%I FOR VALUES FROM (%L) TO (%L)', schema_name, child, schema_name, parent_name, lower_bound, upper_bound);
    END IF;
    PERFORM copy_truncate_triggers(parent_name, child);
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "drop_month_partitions_before"(parent regclass, cutoff timestamptz) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  child record;
  dropped integer := 0;
  month_start timestamptz;
BEGIN
  IF parent = 'public.events'::regclass THEN
    RAISE EXCEPTION 'events is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT n.nspname, c.relname INTO schema_name, parent_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = parent;
  FOR child IN
    SELECT c.relname::text AS name, n.nspname::text AS schema
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE i.inhparent = parent
       AND left(c.relname, length(parent_name) + 1) = parent_name || '_'
       AND substr(c.relname, length(parent_name) + 2) ~ '^[0-9]{6}$'
  LOOP
    month_start := to_date(right(child.name, 6) || '01', 'YYYYMMDD')::timestamp AT TIME ZONE 'UTC';
    IF month_start + interval '1 month' <= cutoff THEN
      EXECUTE format('DROP TABLE %I.%I', child.schema, child.name);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  EXECUTE format('DELETE FROM %I.%I WHERE %I < $1', schema_name, parent_name || '_default', key_column) USING cutoff;
  RETURN dropped;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ensure_day_partitions"(parent regclass, days_ahead integer, from_at timestamptz DEFAULT now()) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  default_name text;
  first_day timestamp := date_trunc('day', from_at AT TIME ZONE 'UTC');
  lower_bound timestamptz;
  upper_bound timestamptz;
  child text;
  has_rows boolean;
BEGIN
  SELECT n.nspname, c.relname INTO schema_name, parent_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = parent;
  default_name := parent_name || '_default';
  FOR step IN 0..days_ahead LOOP
    lower_bound := (first_day + make_interval(days => step)) AT TIME ZONE 'UTC';
    upper_bound := (first_day + make_interval(days => step + 1)) AT TIME ZONE 'UTC';
    child := format('%s_%s', parent_name, to_char(first_day + make_interval(days => step), 'YYYYMMDD'));
    CONTINUE WHEN to_regclass(format('%I.%I', schema_name, child)) IS NOT NULL;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I >= $1 AND %I < $2)', schema_name, default_name, key_column, key_column)
      INTO has_rows USING lower_bound, upper_bound;
    IF has_rows THEN
      RAISE NOTICE 'the DEFAULT partition of % has rows of %; no partition is created for that day', parent, child;
      CONTINUE;
    END IF;
    EXECUTE format('CREATE TABLE %I.%I PARTITION OF %I.%I FOR VALUES FROM (%L) TO (%L)', schema_name, child, schema_name, parent_name, lower_bound, upper_bound);
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "drop_day_partitions_before"(parent regclass, cutoff timestamptz) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  child record;
  dropped integer := 0;
  day_start timestamptz;
BEGIN
  IF parent = 'public.events'::regclass THEN
    RAISE EXCEPTION 'events is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT n.nspname, c.relname INTO schema_name, parent_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = parent;
  FOR child IN
    SELECT c.relname::text AS name, n.nspname::text AS schema
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE i.inhparent = parent
       AND left(c.relname, length(parent_name) + 1) = parent_name || '_'
       AND substr(c.relname, length(parent_name) + 2) ~ '^[0-9]{8}$'
  LOOP
    day_start := to_date(right(child.name, 8), 'YYYYMMDD')::timestamp AT TIME ZONE 'UTC';
    IF day_start + interval '1 day' <= cutoff THEN
      EXECUTE format('DROP TABLE %I.%I', child.schema, child.name);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  EXECUTE format('DELETE FROM %I.%I WHERE %I < $1', schema_name, parent_name || '_default', key_column) USING cutoff;
  RETURN dropped;
END
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "copy_truncate_triggers"(text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "ensure_month_partitions"(text, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "ensure_month_partitions_at"(regclass, integer, timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "drop_month_partitions_before"(regclass, timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "ensure_day_partitions"(regclass, integer, timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "drop_day_partitions_before"(regclass, timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "events_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_catalog.pg_has_role(
    current_user,
    (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.events'::regclass),
    'USAGE'
  ) THEN
    IF TG_OP = 'TRUNCATE' AND current_setting('marquekey.retention', true) = 'on' THEN
      RETURN NULL;
    END IF;
    IF TG_OP = 'DELETE' AND (
      current_setting('marquekey.retention', true) = 'on'
      OR (current_setting('marquekey.test_purge', true) = 'on' AND OLD."mode" <> 'live')
      OR (
        current_setting('marquekey.vendor_purge', true) = OLD."vendor_id"
        AND EXISTS (SELECT 1 FROM public."vendors" WHERE "id" = OLD."vendor_id" AND "status" = 'deleting')
      )
    ) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'events is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER "events_append_only" BEFORE UPDATE OR DELETE ON "events" FOR EACH ROW EXECUTE FUNCTION "events_append_only"();
--> statement-breakpoint
CREATE TRIGGER "events_no_truncate" BEFORE TRUNCATE ON "events" FOR EACH STATEMENT EXECUTE FUNCTION "events_append_only"();
--> statement-breakpoint
SELECT "copy_truncate_triggers"('events', 'events_default');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "webhook_enqueue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target record;
  delivery_id text;
  is_enqueued boolean := false;
  reseller_sees_all boolean := NEW."reseller_id" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "resellers" r
     WHERE r."vendor_id" = NEW."vendor_id" AND r."id" = NEW."reseller_id" AND r."vendor_access" = 'full'
  );
BEGIN
  FOR target IN
    SELECT w."id"
      FROM "webhooks" w
     WHERE w."vendor_id" = NEW."vendor_id"
       AND w."mode" = COALESCE(NEW."mode", 'live')
       AND w."active"
       AND NEW."action" = ANY (w."events")
       AND (w."product_ids" IS NULL OR NEW."product_id" = ANY (w."product_ids"))
       AND (
         (NEW."reseller_id" IS NULL AND w."reseller_id" IS NULL)
         OR w."reseller_id" = NEW."reseller_id"
         OR (w."reseller_id" IS NULL AND reseller_sees_all)
       )
  LOOP
    INSERT INTO "webhook_deliveries" ("id", "vendor_id", "mode", "webhook_id", "event_id", "event_at", "status")
      VALUES ('whd_' || "marquekey_ulid"(), NEW."vendor_id", COALESCE(NEW."mode", 'live'), target."id", NEW."id", NEW."at", 'pending');
    is_enqueued := true;
  END LOOP;
  IF is_enqueued THEN
    PERFORM pg_notify('webhooks', '');
  END IF;
  IF NEW."mode" IS NULL OR NEW."mode" = 'live' THEN
    RETURN NULL;
  END IF;
  FOR target IN
    SELECT s."id"
      FROM "dev_listen_sessions" s
     WHERE s."vendor_id" = NEW."vendor_id"
       AND s."mode" = NEW."mode"
       AND s."ended_at" IS NULL
       AND NEW."action" = ANY (s."events")
       AND (s."product_ids" IS NULL OR NEW."product_id" = ANY (s."product_ids"))
       AND (
         (NEW."reseller_id" IS NULL AND s."reseller_id" IS NULL)
         OR s."reseller_id" = NEW."reseller_id"
         OR (s."reseller_id" IS NULL AND reseller_sees_all)
       )
  LOOP
    delivery_id := 'whd_' || "marquekey_ulid"();
    INSERT INTO "webhook_deliveries" ("id", "vendor_id", "mode", "listen_session_id", "event_id", "event_at", "status")
      VALUES (delivery_id, NEW."vendor_id", NEW."mode", target."id", NEW."id", NEW."at", 'pending');
    PERFORM pg_notify('dev_listen.' || target."id", delivery_id);
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "webhook_enqueue" AFTER INSERT ON "events" FOR EACH ROW EXECUTE FUNCTION "webhook_enqueue"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION hosts_unique_brand_domain() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status NOT IN ('verified', 'failing') THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hosts_unique:' || NEW.host, 0));
  IF EXISTS (
    SELECT 1 FROM product_hosts
     WHERE host = NEW.host AND (verified_at IS NOT NULL OR alias_until IS NOT NULL)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'unique_violation', CONSTRAINT = 'hosts_unique',
      MESSAGE = format('host %s is already a product host', NEW.host);
  END IF;
  IF EXISTS (SELECT 1 FROM vendors WHERE NEW.host = ANY (reserved_hosts) AND id <> NEW.vendor_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'unique_violation', CONSTRAINT = 'hosts_unique',
      MESSAGE = format('host %s is reserved by a deleted vendor', NEW.host);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION hosts_unique_product_host() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verified_at IS NULL AND NEW.alias_until IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hosts_unique:' || NEW.host, 0));
  IF EXISTS (SELECT 1 FROM brand_domains WHERE host = NEW.host AND status IN ('verified', 'failing')) THEN
    RAISE EXCEPTION USING ERRCODE = 'unique_violation', CONSTRAINT = 'hosts_unique',
      MESSAGE = format('host %s is already a store or portal domain', NEW.host);
  END IF;
  IF EXISTS (SELECT 1 FROM vendors WHERE NEW.host = ANY (reserved_hosts) AND id <> NEW.vendor_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'unique_violation', CONSTRAINT = 'hosts_unique',
      MESSAGE = format('host %s is reserved by a deleted vendor', NEW.host);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER hosts_unique BEFORE INSERT OR UPDATE OF host, status ON brand_domains
  FOR EACH ROW EXECUTE FUNCTION hosts_unique_brand_domain();
--> statement-breakpoint
CREATE TRIGGER hosts_unique BEFORE INSERT OR UPDATE OF host, verified_at, alias_until ON product_hosts
  FOR EACH ROW EXECUTE FUNCTION hosts_unique_product_host();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION license_commercial_required() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_vendor text;
  target_product text;
  target_mode text;
  target_license text;
BEGIN
  IF TG_TABLE_NAME = 'licenses' THEN
    target_vendor := NEW.vendor_id;
    target_product := NEW.product_id;
    target_mode := NEW.mode;
    target_license := NEW.id;
  ELSE
    target_vendor := OLD.vendor_id;
    target_product := OLD.product_id;
    target_mode := OLD.mode;
    target_license := OLD.license_id;
  END IF;
  IF EXISTS (
    SELECT 1 FROM licenses
     WHERE vendor_id = target_vendor AND product_id = target_product AND mode = target_mode AND id = target_license
  ) AND NOT EXISTS (
    SELECT 1 FROM license_commercial
     WHERE vendor_id = target_vendor AND product_id = target_product AND mode = target_mode
       AND license_id = target_license
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'check_violation', CONSTRAINT = 'license_commercial_required',
      MESSAGE = format('license %s has no commercial terms', target_license);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER license_commercial_required AFTER INSERT ON licenses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION license_commercial_required();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER license_commercial_required AFTER DELETE OR UPDATE OF vendor_id, product_id, mode, license_id
  ON license_commercial DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION license_commercial_required();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "license_vendor_id"("p_license_id" text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog, pg_temp
  AS $$ SELECT "vendor_id" FROM "licenses" WHERE "id" = "p_license_id" $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "product_vendor_id"("p_product_id" text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog, pg_temp
  AS $$ SELECT "vendor_id" FROM "products" WHERE "id" = "p_product_id" $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "license_vendor_id"(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "product_vendor_id"(text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'marquekey_api') THEN
    GRANT EXECUTE ON FUNCTION "license_vendor_id"(text) TO "marquekey_api";
    GRANT EXECUTE ON FUNCTION "product_vendor_id"(text) TO "marquekey_api";
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "reseller_exchange_vendor_id"("p_token_hash" text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog, pg_temp
  AS $$ SELECT "vendor_id" FROM "resellers" WHERE "exchange_token_hash" = "p_token_hash" $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "reseller_exchange_vendor_id"(text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'marquekey_api') THEN
    GRANT EXECUTE ON FUNCTION "reseller_exchange_vendor_id"(text) TO "marquekey_api";
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_memberships_fk" FOREIGN KEY ("vendor_id", "created_by")
  REFERENCES "memberships" ("vendor_id", "user_id") ON DELETE SET NULL ("created_by");
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_reseller_members_fk" FOREIGN KEY ("vendor_id", "reseller_id", "reseller_creator_id")
  REFERENCES "reseller_members" ("vendor_id", "reseller_id", "user_id") ON DELETE SET NULL ("reseller_creator_id");
--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_memberships_fk" FOREIGN KEY ("vendor_id", "invited_by")
  REFERENCES "memberships" ("vendor_id", "user_id") ON DELETE SET NULL ("invited_by");
--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_memberships_fk" FOREIGN KEY ("vendor_id", "requested_by")
  REFERENCES "memberships" ("vendor_id", "user_id") ON DELETE SET NULL ("requested_by");
--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_overridden_by_fk" FOREIGN KEY ("vendor_id", "overridden_by")
  REFERENCES "memberships" ("vendor_id", "user_id") ON DELETE SET NULL ("overridden_by");
--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_product_hosts_fk" FOREIGN KEY ("vendor_id", "product_id", "mode", "src_host_id")
  REFERENCES "product_hosts" ("vendor_id", "product_id", "mode", "id");
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "products" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_modes" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_features" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_limits" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_metadata_schemas" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "plans" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "plan_entitlements" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "plan_store_terms" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "prices" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "addons" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "support_levels" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "customers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "contacts" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "licenses" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "license_documents" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "license_overrides" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "license_commercial" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "license_bulk_operations" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "offline_requests" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "activations" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "webhooks" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "webhook_deliveries" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "orders" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "subscriptions" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "store_customers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "store_magic_links" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "store_settings" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "store_plans" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "stripe_customers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "stripe_cancellations" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "provider_mappings" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "provider_subscriptions" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "trials" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "trial_claims" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "trial_abuse_signals" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "trial_requests" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "sales_contacts" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "portal_offline_uploads" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "brands" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "brand_assets" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "brand_palette_tokens" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "artifacts" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "artifact_files" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "artifact_storage" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "artifact_downloads" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "resellers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_reports" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_daily_peaks" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_meters" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_alert_rules" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_periods" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "usage_invoice_items" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "reseller_issuers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "reseller_issuer_certificates" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_issuers" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_issuer_certificates" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_brand_schemas" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_brands" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_brand_versions" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "distribution_brand_assets" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "emission_reports" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "environments" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "floating_leases" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "relays" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "airgap_batches" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "role_definitions" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "product_role_grants" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "sso_identities" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "scim_users" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "scim_groups" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "scim_group_members" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "scim_group_mappings" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "audit_settings" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "audit_chain" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "audit_exports" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "audit_export_parts" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "siem_destinations" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "report_runs" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "brand_assignments" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
CREATE POLICY "vendor_isolation" ON "kms_keys" USING ("vendor_id" = current_setting('app.vendor_id', true)) WITH CHECK ("vendor_id" = current_setting('app.vendor_id', true));
--> statement-breakpoint
INSERT INTO "instance_update_state" ("id") VALUES (true) ON CONFLICT DO NOTHING;
