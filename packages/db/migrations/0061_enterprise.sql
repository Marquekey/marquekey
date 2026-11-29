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
	"last_import_at" timestamp with time zone,
	"last_export_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relays_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "relays_public_key" UNIQUE("public_key"),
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
CREATE TABLE "audit_exports" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"filters" jsonb NOT NULL,
	"format" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"file_sha256" text,
	"bytes_enc" text,
	"expires_at" timestamp with time zone NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_exports_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "audit_exports_format_known" CHECK ("audit_exports"."format" in ('jsonl', 'csv')),
	CONSTRAINT "audit_exports_status_known" CHECK ("audit_exports"."status" in ('pending', 'ready', 'failed', 'expired')),
	CONSTRAINT "audit_exports_file_sha256_format" CHECK ("audit_exports"."file_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_exports_bytes_enc_format" CHECK ("audit_exports"."bytes_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "audit_exports_ready_file" CHECK ("audit_exports"."status" <> 'ready' or ("audit_exports"."file_sha256" is not null and "audit_exports"."bytes_enc" is not null))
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
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_brands_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "distribution_brands_mode" CHECK ("distribution_brands"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "distribution_brands_current_version" CHECK ("distribution_brands"."current_version" >= 1)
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
	"key_ref" text NOT NULL,
	"public_key" text NOT NULL,
	"purpose" text NOT NULL,
	"credentials_enc" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kms_keys_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "kms_keys_provider_known" CHECK ("kms_keys"."provider" in ('gcp_kms', 'vault_transit', 'pkcs11', 'aws_kms')),
	CONSTRAINT "kms_keys_purpose_known" CHECK ("kms_keys"."purpose" in ('issuer', 'distribution', 'root')),
	CONSTRAINT "kms_keys_status_known" CHECK ("kms_keys"."status" in ('active', 'failing', 'retired')),
	CONSTRAINT "kms_keys_credentials_enc_format" CHECK ("kms_keys"."credentials_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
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
CREATE TABLE "reseller_issuers" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text NOT NULL,
	"kid" text NOT NULL,
	"public_key" text NOT NULL,
	"private_key_enc" text,
	"certificate" text,
	"cap" text[] DEFAULT '{}'::text[] NOT NULL,
	"nbf" timestamp with time zone,
	"exp" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reseller_issuers_pk" PRIMARY KEY("vendor_id","product_id","mode","kid"),
	CONSTRAINT "reseller_issuers_mode" CHECK ("reseller_issuers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "reseller_issuers_status_known" CHECK ("reseller_issuers"."status" in ('pending', 'active', 'retired', 'revoked')),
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
CREATE TABLE "siem_destinations" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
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
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "siem_destinations_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "siem_destinations_provider_known" CHECK ("siem_destinations"."provider" in ('http', 'splunk', 'datadog', 'elasticsearch', 'loki', 'betterstack')),
	CONSTRAINT "siem_destinations_status_known" CHECK ("siem_destinations"."status" in ('active', 'paused', 'failing')),
	CONSTRAINT "siem_destinations_secret_enc_format" CHECK ("siem_destinations"."secret_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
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
	"idp_mfa_satisfies_policy" boolean DEFAULT false NOT NULL,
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
ALTER TABLE "resellers" ADD COLUMN "src_host_id" text;--> statement-breakpoint
ALTER TABLE "airgap_batches" ADD CONSTRAINT "airgap_batches_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airgap_batches" ADD CONSTRAINT "airgap_batches_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airgap_batches" ADD CONSTRAINT "airgap_batches_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airgap_batches" ADD CONSTRAINT "airgap_batches_relays_fk" FOREIGN KEY ("vendor_id","product_id","mode","relay_id") REFERENCES "public"."relays"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relays" ADD CONSTRAINT "relays_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relays" ADD CONSTRAINT "relays_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relays" ADD CONSTRAINT "relays_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_chain" ADD CONSTRAINT "audit_chain_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuers" ADD CONSTRAINT "reseller_issuers_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
CREATE UNIQUE INDEX "emission_reports_one_valid" ON "emission_reports" USING btree ("reseller_id","period") WHERE "emission_reports"."status" = 'valid';--> statement-breakpoint
CREATE INDEX "floating_leases_pool" ON "floating_leases" USING btree ("license_id","expires_at") WHERE "floating_leases"."released_at" is null;--> statement-breakpoint
CREATE INDEX "floating_leases_activation" ON "floating_leases" USING btree ("activation_id");--> statement-breakpoint
CREATE INDEX "reseller_issuers_reseller" ON "reseller_issuers" USING btree ("reseller_id");--> statement-breakpoint
CREATE INDEX "reseller_members_user" ON "reseller_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "role_definitions_vendor_name" ON "role_definitions" USING btree ("vendor_id",lower("name"));--> statement-breakpoint
CREATE INDEX "scim_group_members_user" ON "scim_group_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scim_groups_connection_name" ON "scim_groups" USING btree ("sso_connection_id",lower("display_name"));--> statement-breakpoint
CREATE UNIQUE INDEX "scim_groups_connection_external" ON "scim_groups" USING btree ("sso_connection_id","external_id");--> statement-breakpoint
CREATE INDEX "sso_auth_requests_expires_at" ON "sso_auth_requests" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sso_connection_domains_domain" ON "sso_connection_domains" USING btree ("domain_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sso_identities_connection_user" ON "sso_identities" USING btree ("sso_connection_id","user_id");--> statement-breakpoint
CREATE INDEX "sso_identities_user" ON "sso_identities" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "issuer_keys" ADD CONSTRAINT "issuer_keys_kms_keys_fk" FOREIGN KEY ("vendor_id","kms_key_id") REFERENCES "public"."kms_keys"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_kms_keys_fk" FOREIGN KEY ("vendor_id","kms_key_id") REFERENCES "public"."kms_keys"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id");