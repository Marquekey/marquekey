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
	"takeovers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deactivated_at" timestamp with time zone,
	"slot_released_at" timestamp with time zone,
	CONSTRAINT "activations_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "activations_license_tk" UNIQUE("vendor_id","product_id","mode","license_id","id"),
	CONSTRAINT "activations_mode" CHECK ("activations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "activations_status_known" CHECK ("activations"."status" in ('active', 'deactivated')),
	CONSTRAINT "activations_document_terms_hash_format" CHECK ("activations"."document_terms_hash" ~ '^[0-9a-f]{64}$'),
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
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_key_hash_key" UNIQUE("key_hash"),
	CONSTRAINT "api_keys_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "api_keys_mode" CHECK ("api_keys"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "api_keys_key_hash_format" CHECK ("api_keys"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "api_keys_reseller_id_reseller_product_id" CHECK (("api_keys"."reseller_id" is null) = ("api_keys"."reseller_product_id" is null)),
	CONSTRAINT "api_keys_reseller_product_ids" CHECK ("api_keys"."reseller_id" is null or "api_keys"."product_ids" is not distinct from array["api_keys"."reseller_product_id"]),
	CONSTRAINT "api_keys_expires_after_creation" CHECK ("api_keys"."expires_at" > "api_keys"."created_at")
);
--> statement-breakpoint
CREATE TABLE "auth_policies" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"session_max_age_hours" integer,
	"session_idle_minutes" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_policies_max_age" CHECK ("auth_policies"."session_max_age_hours" is null or "auth_policies"."session_max_age_hours" > 0),
	CONSTRAINT "auth_policies_idle" CHECK ("auth_policies"."session_idle_minutes" is null or "auth_policies"."session_idle_minutes" > 0)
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
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "customers_vendor_mode_scope_tk" UNIQUE("vendor_id","mode","reseller_scope","id"),
	CONSTRAINT "customers_mode" CHECK ("customers"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "customers_reseller_id_reseller_product_id" CHECK (("customers"."reseller_id" is null) = ("customers"."reseller_product_id" is null))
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
CREATE TABLE "email_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text,
	"mode" text,
	"payload_enc" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "email_outbox_mode" CHECK ("email_outbox"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "email_outbox_payload_enc_format" CHECK ("email_outbox"."payload_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "email_outbox_status_known" CHECK ("email_outbox"."status" in ('pending', 'sent', 'failed', 'suppressed_test')),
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
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response" jsonb NOT NULL,
	"status_code" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("vendor_id","mode","key"),
	CONSTRAINT "idempotency_keys_mode" CHECK ("idempotency_keys"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "idempotency_keys_request_hash_format" CHECK ("idempotency_keys"."request_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "instance_backup_copies" (
	"instance_backup_id" text NOT NULL,
	"storage_destination_id" text NOT NULL,
	"prefix" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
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
	"pending_private_key_enc" text,
	"manifest_key_enc" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" text,
	CONSTRAINT "instance_recovery_keys_pending_shape" CHECK (("instance_recovery_keys"."status" = 'pending') = ("instance_recovery_keys"."pending_private_key_enc" is not null)),
	CONSTRAINT "instance_recovery_keys_confirmed_shape" CHECK (("instance_recovery_keys"."status" = 'pending') = ("instance_recovery_keys"."confirmed_at" is null)),
	CONSTRAINT "instance_recovery_keys_status_known" CHECK ("instance_recovery_keys"."status" in ('pending', 'active', 'retired')),
	CONSTRAINT "instance_recovery_keys_recipient_format" CHECK ("instance_recovery_keys"."recipient" ~ '^age1[02-9ac-hj-np-z]{58}$'),
	CONSTRAINT "instance_recovery_keys_pending_private_key_enc_format" CHECK ("instance_recovery_keys"."pending_private_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "instance_recovery_keys_manifest_key_enc_format" CHECK ("instance_recovery_keys"."manifest_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "instance_license" (
	"id" text PRIMARY KEY DEFAULT 'instance' NOT NULL,
	"bundle" text,
	"state" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_license_single_row" CHECK ("instance_license"."id" = 'instance'),
	CONSTRAINT "instance_license_state_known" CHECK ("instance_license"."state" in ('poc', 'valid', 'grace', 'expired', 'unlicensed'))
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
	"token_hash" text NOT NULL,
	"invited_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "invitations_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "invitations_role_known" CHECK ("invitations"."role" in ('owner', 'admin', 'developer', 'sales', 'support', 'viewer', 'none')),
	CONSTRAINT "invitations_token_hash_format" CHECK ("invitations"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "invitations_accepted_or_revoked" CHECK ("invitations"."accepted_at" is null or "invitations"."revoked_at" is null)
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
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_pk" PRIMARY KEY("vendor_id","user_id"),
	CONSTRAINT "memberships_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "memberships_role_known" CHECK ("memberships"."role" in ('owner', 'admin', 'developer', 'sales', 'support', 'viewer', 'none'))
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"notification_event_id" text NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"send_after" timestamp with time zone NOT NULL,
	"skip_reason" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_deliveries_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "notification_deliveries_status_known" CHECK ("notification_deliveries"."status" in ('pending', 'sent', 'skipped')),
	CONSTRAINT "notification_deliveries_sent_shape" CHECK (("notification_deliveries"."status" = 'sent') = ("notification_deliveries"."sent_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "notification_events" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text,
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_ref" text NOT NULL,
	"subject_name" text NOT NULL,
	"user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"excluded_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"group_key" text,
	"dedupe_key" text NOT NULL,
	"data" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"fanned_out_at" timestamp with time zone,
	CONSTRAINT "notification_events_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "notification_events_vendor_id_id" UNIQUE("vendor_id","id"),
	CONSTRAINT "notification_events_mode" CHECK ("notification_events"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "notification_events_severity_known" CHECK ("notification_events"."severity" in ('info', 'warning', 'critical'))
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"user_id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"event_type" text NOT NULL,
	"in_app" boolean NOT NULL,
	"email" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_pk" PRIMARY KEY("user_id","vendor_id","event_type")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"user_id" text NOT NULL,
	"notification_event_id" text NOT NULL,
	"read_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_vendor_tk" UNIQUE("vendor_id","id")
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
	CONSTRAINT "plans_vendor_product_mode_slug" UNIQUE("vendor_id","product_id","mode","slug"),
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
	"created_by" text NOT NULL,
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
CREATE TABLE "product_features" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"key" text NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sellable" boolean DEFAULT true NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "product_features_pk" PRIMARY KEY("vendor_id","product_id","key"),
	CONSTRAINT "product_features_key_format" CHECK ("product_features"."key" ~ '^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$')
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
	"alias_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_hosts_host_key" UNIQUE("host"),
	CONSTRAINT "product_hosts_vendor_product_tk" UNIQUE("vendor_id","product_id","id"),
	CONSTRAINT "product_hosts_mode" CHECK ("product_hosts"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "product_hosts_source_known" CHECK ("product_hosts"."source" in ('installer', 'txt', 'external')),
	CONSTRAINT "product_hosts_reseller_mode" CHECK ("product_hosts"."reseller_id" is null or "product_hosts"."mode" is not null),
	CONSTRAINT "product_hosts_host_format" CHECK ("product_hosts"."host" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
);
--> statement-breakpoint
CREATE TABLE "product_limits" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"key" text NOT NULL,
	"feature_key" text,
	"unit" text,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "product_limits_pk" PRIMARY KEY("vendor_id","product_id","key"),
	CONSTRAINT "product_limits_key_format" CHECK ("product_limits"."key" ~ '^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$')
);
--> statement-breakpoint
CREATE TABLE "product_metadata_schemas" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"version" integer NOT NULL,
	"schema" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_metadata_schemas_pk" PRIMARY KEY("vendor_id","product_id","version"),
	CONSTRAINT "product_metadata_schemas_version_positive" CHECK ("product_metadata_schemas"."version" >= 1)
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
CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	"locked_until" timestamp with time zone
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
	"contact_email" text NOT NULL,
	"exchange_token_hash" text,
	"report_pull_key_enc" text,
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
	CONSTRAINT "sessions_cli_token_hash_format" CHECK ("sessions"."cli_token_hash" ~ '^[0-9a-f]{64}$')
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
	"status" text DEFAULT 'active' NOT NULL,
	"custody" text NOT NULL,
	"private_key_enc" text,
	"kms_key_id" text,
	"backup_downloaded_at" timestamp with time zone,
	"min_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roots_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "roots_mode" CHECK ("roots"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "roots_status_known" CHECK ("roots"."status" in ('active', 'retired', 'compromised')),
	CONSTRAINT "roots_custody_known" CHECK ("roots"."custody" in ('server', 'root_app', 'kms')),
	CONSTRAINT "roots_private_key_enc_format" CHECK ("roots"."private_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "roots_server_custody" CHECK (("roots"."custody" = 'server') = ("roots"."private_key_enc" is not null)),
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
	CONSTRAINT "two_factors_backup_codes_format" CHECK ("two_factors"."backup_codes" ~ '^(\$ba\$[0-9]+\$)?([0-9a-f]{2}){41,}$')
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
	CONSTRAINT "vendor_kek_status_known" CHECK ("vendor_kek"."status" in ('active', 'retiring', 'destroyed')),
	CONSTRAINT "vendor_kek_version_positive" CHECK ("vendor_kek"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"region_key" text,
	"deletion_requested_at" timestamp with time zone,
	"reserved_until" timestamp with time zone,
	"moved_to_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendors_slug_key" UNIQUE("slug"),
	CONSTRAINT "vendors_status_known" CHECK ("vendors"."status" in ('active', 'read_only', 'restricted', 'suspended', 'moving', 'deleting', 'deleted')),
	CONSTRAINT "vendors_slug_format" CHECK ("vendors"."slug" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"webhook_id" text NOT NULL,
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
ALTER TABLE "activations" ADD CONSTRAINT "activations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activations" ADD CONSTRAINT "activations_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activations" ADD CONSTRAINT "activations_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activations" ADD CONSTRAINT "activations_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_requests" ADD CONSTRAINT "offline_requests_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_requests" ADD CONSTRAINT "offline_requests_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_requests" ADD CONSTRAINT "offline_requests_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_resellers_fk" FOREIGN KEY ("vendor_id","reseller_product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_policies" ADD CONSTRAINT "auth_policies_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "break_glass" ADD CONSTRAINT "break_glass_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_customers_fk" FOREIGN KEY ("vendor_id","mode","customer_id") REFERENCES "public"."customers"("vendor_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_resellers_fk" FOREIGN KEY ("vendor_id","reseller_product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backup_copies" ADD CONSTRAINT "instance_backup_copies_instance_backup_id_instance_backups_id_fk" FOREIGN KEY ("instance_backup_id") REFERENCES "public"."instance_backups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backup_copies" ADD CONSTRAINT "instance_backup_copies_storage_destination_id_storage_destinations_id_fk" FOREIGN KEY ("storage_destination_id") REFERENCES "public"."storage_destinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backup_destinations" ADD CONSTRAINT "instance_backup_destinations_storage_destination_id_storage_destinations_id_fk" FOREIGN KEY ("storage_destination_id") REFERENCES "public"."storage_destinations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_backups" ADD CONSTRAINT "instance_backups_instance_recovery_key_id_instance_recovery_keys_id_fk" FOREIGN KEY ("instance_recovery_key_id") REFERENCES "public"."instance_recovery_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notification_events_fk" FOREIGN KEY ("vendor_id","notification_event_id") REFERENCES "public"."notification_events"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_notification_events_fk" FOREIGN KEY ("vendor_id","notification_event_id") REFERENCES "public"."notification_events"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkeys" ADD CONSTRAINT "passkeys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_features" ADD CONSTRAINT "product_features_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_features" ADD CONSTRAINT "product_features_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_hosts" ADD CONSTRAINT "product_hosts_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_limits" ADD CONSTRAINT "product_limits_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_limits" ADD CONSTRAINT "product_limits_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_limits" ADD CONSTRAINT "product_limits_product_features_fk" FOREIGN KEY ("vendor_id","product_id","feature_key") REFERENCES "public"."product_features"("vendor_id","product_id","key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_metadata_schemas" ADD CONSTRAINT "product_metadata_schemas_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_metadata_schemas" ADD CONSTRAINT "product_metadata_schemas_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_modes" ADD CONSTRAINT "product_modes_issuer_keys_fk" FOREIGN KEY ("vendor_id","product_id","mode","active_issuer_kid") REFERENCES "public"."issuer_keys"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_plans_fk" FOREIGN KEY ("vendor_id","product_id","mode","plan_id") REFERENCES "public"."plans"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "setting_changes" ADD CONSTRAINT "setting_changes_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_settings" ADD CONSTRAINT "vendor_settings_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_issuer_keys_fk" FOREIGN KEY ("vendor_id","product_id","mode","kid") REFERENCES "public"."issuer_keys"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_certificates" ADD CONSTRAINT "issuer_certificates_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_keys" ADD CONSTRAINT "issuer_keys_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_keys" ADD CONSTRAINT "issuer_keys_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issuer_keys" ADD CONSTRAINT "issuer_keys_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "two_factors" ADD CONSTRAINT "two_factors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_reports" ADD CONSTRAINT "usage_reports_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_reports" ADD CONSTRAINT "usage_reports_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_reports" ADD CONSTRAINT "usage_reports_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_change_requests" ADD CONSTRAINT "email_change_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_change_requests" ADD CONSTRAINT "email_change_requests_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_kek" ADD CONSTRAINT "vendor_kek_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhooks_fk" FOREIGN KEY ("vendor_id","mode","webhook_id") REFERENCES "public"."webhooks"("vendor_id","mode","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_resellers_fk" FOREIGN KEY ("vendor_id","reseller_product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activations_one_live_per_instance" ON "activations" USING btree ("vendor_id","product_id","mode","license_id","instance_jkt") WHERE "activations"."status" <> 'deactivated';--> statement-breakpoint
CREATE INDEX "activations_live_last_seen" ON "activations" USING btree ("vendor_id","last_seen_at") WHERE "activations"."mode" = 'live' and "activations"."status" = 'active';--> statement-breakpoint
CREATE INDEX "activations_license_instance" ON "activations" USING btree ("license_id","instance_jkt","deactivated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "instance_challenges_expires_at" ON "instance_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "offline_requests_request_hash" ON "offline_requests" USING btree ("vendor_id","product_id","mode","request_hash");--> statement-breakpoint
CREATE INDEX "api_keys_vendor_id_mode" ON "api_keys" USING btree ("vendor_id","mode");--> statement-breakpoint
CREATE INDEX "break_glass_user_id" ON "break_glass" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_customer_email" ON "contacts" USING btree ("vendor_id","mode","customer_id",lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "customers_external_ref" ON "customers" USING btree ("vendor_id","mode","external_ref") WHERE "customers"."external_ref" is not null;--> statement-breakpoint
CREATE INDEX "domains_hostname" ON "domains" USING btree ("hostname");--> statement-breakpoint
CREATE INDEX "email_outbox_pending" ON "email_outbox" USING btree ("next_attempt_at") WHERE "email_outbox"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "events_vendor_at" ON "events" USING btree ("vendor_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "events_vendor_license_at" ON "events" USING btree ("vendor_id","license_id","at");--> statement-breakpoint
CREATE INDEX "idempotency_keys_created_at" ON "idempotency_keys" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "instance_backup_copies_storage_destination_id" ON "instance_backup_copies" USING btree ("storage_destination_id");--> statement-breakpoint
CREATE UNIQUE INDEX "instance_backups_one_active" ON "instance_backups" USING btree ((true)) WHERE "instance_backups"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "instance_backups_queued_at" ON "instance_backups" USING btree ("queued_at");--> statement-breakpoint
CREATE UNIQUE INDEX "instance_recovery_keys_one_active" ON "instance_recovery_keys" USING btree ((true)) WHERE "instance_recovery_keys"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "instance_recovery_keys_one_pending" ON "instance_recovery_keys" USING btree ((true)) WHERE "instance_recovery_keys"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_one_pending_per_email" ON "invitations" USING btree ("vendor_id",lower("email")) WHERE "invitations"."accepted_at" is null and "invitations"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "invitations_pending_expires_at" ON "invitations" USING btree ("expires_at") WHERE "invitations"."accepted_at" is null;--> statement-breakpoint
CREATE INDEX "license_documents_live_iat" ON "license_documents" USING btree ("vendor_id","iat","license_id") WHERE "license_documents"."mode" = 'live';--> statement-breakpoint
CREATE INDEX "license_documents_license_id" ON "license_documents" USING btree ("license_id","iat");--> statement-breakpoint
CREATE UNIQUE INDEX "license_keys_one_current" ON "license_keys" USING btree ("license_id") WHERE "license_keys"."status" = 'current';--> statement-breakpoint
CREATE INDEX "licenses_vendor_mode_customer" ON "licenses" USING btree ("vendor_id","mode","customer_id");--> statement-breakpoint
CREATE INDEX "licenses_vendor_product_mode_status" ON "licenses" USING btree ("vendor_id","product_id","mode","status");--> statement-breakpoint
CREATE INDEX "licenses_status_contract" ON "licenses" USING btree ("status","contract_ends_at");--> statement-breakpoint
CREATE INDEX "memberships_user_id" ON "memberships" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_event_id_user_id" ON "notification_deliveries" USING btree ("notification_event_id","user_id");--> statement-breakpoint
CREATE INDEX "notification_deliveries_pending_by_user" ON "notification_deliveries" USING btree ("user_id","send_after") WHERE "notification_deliveries"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "notification_events_vendor_id_dedupe_key" ON "notification_events" USING btree ("vendor_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "notification_events_pending_fanout" ON "notification_events" USING btree ("occurred_at") WHERE "notification_events"."fanned_out_at" is null;--> statement-breakpoint
CREATE INDEX "notification_preferences_vendor_id_event_type" ON "notification_preferences" USING btree ("vendor_id","event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_user_id_event_id" ON "notifications" USING btree ("user_id","notification_event_id");--> statement-breakpoint
CREATE INDEX "notifications_user_id_created_at" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_unread_by_user" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "passkeys_user_id" ON "passkeys" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "plans_floating" ON "plans" USING btree ("vendor_id") WHERE "plans"."licensing_model" = 'floating';--> statement-breakpoint
CREATE INDEX "platform_tokens_created_by" ON "platform_tokens" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "sessions_user_id" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_vendor_id" ON "sessions" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "setting_changes_vendor_id_at" ON "setting_changes" USING btree ("vendor_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "storage_destinations_one_default" ON "storage_destinations" USING btree ("is_default") WHERE "storage_destinations"."is_default";--> statement-breakpoint
CREATE INDEX "usage_reports_activation_reported_at" ON "usage_reports" USING btree ("activation_id","reported_at");--> statement-breakpoint
CREATE INDEX "usage_reports_vendor_received_at" ON "usage_reports" USING btree ("vendor_id","received_at");--> statement-breakpoint
CREATE INDEX "accounts_user_id" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_provider_account" ON "accounts" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "email_change_requests_user_id" ON "email_change_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "users_unverified_created_at" ON "users" USING btree ("created_at") WHERE not "users"."email_verified";--> statement-breakpoint
CREATE INDEX "verifications_identifier" ON "verifications" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_kek_one_active" ON "vendor_kek" USING btree ("vendor_id") WHERE "vendor_kek"."status" = 'active';--> statement-breakpoint
CREATE INDEX "webhook_deliveries_pending" ON "webhook_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_webhook" ON "webhook_deliveries" USING btree ("webhook_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "webhooks_active_vendor_mode" ON "webhooks" USING btree ("vendor_id","mode") WHERE "webhooks"."active";