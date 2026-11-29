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
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"past_due_since" timestamp with time zone,
	"last_payment_error" text,
	"stripe_read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_subscriptions_stripe_customer_id_key" UNIQUE("stripe_customer_id"),
	CONSTRAINT "vendor_subscriptions_stripe_subscription_id_key" UNIQUE("stripe_subscription_id"),
	CONSTRAINT "vendor_subscriptions_status_known" CHECK ("vendor_subscriptions"."status" in ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'unpaid', 'canceled', 'paused'))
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
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_exports_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "data_exports_status_known" CHECK ("data_exports"."status" in ('pending', 'running', 'ready', 'failed', 'expired')),
	CONSTRAINT "data_exports_scope_known" CHECK ("data_exports"."scope" in ('test', 'live', 'both')),
	CONSTRAINT "data_exports_sha256_format" CHECK ("data_exports"."sha256" ~ '^[0-9a-f]{64}$'),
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
	CONSTRAINT "data_imports_status_known" CHECK ("data_imports"."status" in ('validating', 'ready', 'applying', 'applied', 'failed'))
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
	"last_error" text,
	"retry_after" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "domain_certificates_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "domain_certificates_kind_known" CHECK ("domain_certificates"."kind" in ('store', 'portal', 'src', 'platform_wildcard')),
	CONSTRAINT "domain_certificates_status_known" CHECK ("domain_certificates"."status" in ('pending', 'active', 'failed', 'revoked')),
	CONSTRAINT "domain_certificates_host_format" CHECK ("domain_certificates"."host" ~ '^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
	CONSTRAINT "domain_certificates_key_enc_format" CHECK ("domain_certificates"."key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "domain_certificates_vendor" CHECK (("domain_certificates"."vendor_id" is null) = ("domain_certificates"."kind" = 'platform_wildcard')),
	CONSTRAINT "domain_certificates_active_shape" CHECK ("domain_certificates"."status" <> 'active' or ("domain_certificates"."cert_pem" is not null and "domain_certificates"."key_enc" is not null and "domain_certificates"."not_after" is not null))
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
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_access_grants_vendor_tk" UNIQUE("vendor_id","id"),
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
ALTER TABLE "vendors" ADD COLUMN "moved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vendors" ADD COLUMN "reserved_hosts" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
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
CREATE INDEX "platform_stripe_events_received_at" ON "platform_stripe_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "vendor_subscriptions_plan_id" ON "vendor_subscriptions" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "data_exports_vendor_created" ON "data_exports" USING btree ("vendor_id","created_at");--> statement-breakpoint
CREATE INDEX "data_imports_vendor_created" ON "data_imports" USING btree ("vendor_id","created_at");--> statement-breakpoint
CREATE INDEX "acme_issuances_domain_at" ON "acme_issuances" USING btree ("registered_domain","at");--> statement-breakpoint
CREATE UNIQUE INDEX "domain_certificates_live_host" ON "domain_certificates" USING btree ("host") WHERE "domain_certificates"."status" in ('pending', 'active');--> statement-breakpoint
CREATE INDEX "domain_certificates_status_retry" ON "domain_certificates" USING btree ("status","retry_after");--> statement-breakpoint
CREATE INDEX "cloud_plan_versions_plan_id" ON "cloud_plan_versions" USING btree ("plan_id","effective_from");--> statement-breakpoint
CREATE INDEX "vendor_plan_changes_vendor_at" ON "vendor_plan_changes" USING btree ("vendor_id","at");--> statement-breakpoint
CREATE INDEX "vendor_plans_plan_id" ON "vendor_plans" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "support_access_grants_vendor_requested" ON "support_access_grants" USING btree ("vendor_id","requested_at");