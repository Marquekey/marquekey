CREATE TABLE "root_certificates" (
	"id" text PRIMARY KEY NOT NULL,
	"root_kid" text NOT NULL,
	"client_id" text,
	"issuer_kid" text NOT NULL,
	"token" text NOT NULL,
	"nbf" timestamp with time zone NOT NULL,
	"exp" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "root_client_assets" (
	"client_id" text NOT NULL,
	"sha256" text NOT NULL,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "root_client_assets_client_id_sha256_pk" PRIMARY KEY("client_id","sha256"),
	CONSTRAINT "root_client_assets_sha256_format" CHECK ("root_client_assets"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "root_client_brand_versions" (
	"client_id" text NOT NULL,
	"version" integer NOT NULL,
	"brand" jsonb NOT NULL,
	"assets" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "root_client_brand_versions_client_id_version_pk" PRIMARY KEY("client_id","version")
);
--> statement-breakpoint
CREATE TABLE "root_clients" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"current_brand_version" integer NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "root_clients_slug_unique" UNIQUE("slug"),
	CONSTRAINT "root_clients_slug_format" CHECK ("root_clients"."slug" ~ '^[a-z0-9][a-z0-9-]{0,39}$')
);
--> statement-breakpoint
CREATE TABLE "distribution_issuers" (
	"kid" text PRIMARY KEY NOT NULL,
	"root_kid" text NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"certificate" text NOT NULL,
	"exp" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_issuers_public_key_format" CHECK ("distribution_issuers"."public_key" ~ '^[A-Za-z0-9_-]+$' and char_length("distribution_issuers"."public_key") = 2646)
);
--> statement-breakpoint
CREATE TABLE "root_keys" (
	"kid" text PRIMARY KEY GENERATED ALWAYS AS (rtrim(translate(encode(sha256(('{"alg":"mldsa65-ed25519","kty":"AKP","pub":"' || regexp_replace("public_key", '^mk_pub_[a-z]+_', '') || '"}')::bytea), 'base64'), '+/', '-_'), '=')) STORED NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"subs" text[] DEFAULT '{}'::text[] NOT NULL,
	"sub_keys" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revocation" text,
	"revocation_seq" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "root_keys_mode_known" CHECK ("root_keys"."mode" in ('test', 'live')),
	CONSTRAINT "root_keys_public_key_format" CHECK ("root_keys"."public_key" ~ '^mk_pub_(live|test|dev)_[A-Za-z0-9_-]+$' and char_length("root_keys"."public_key") = case when starts_with("root_keys"."public_key", 'mk_pub_dev_') then 2657 else 2658 end),
	CONSTRAINT "root_keys_revocation_revocation_seq" CHECK (("root_keys"."revocation" is null) = ("root_keys"."revocation_seq" is null))
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "sessions_token_hash_format" CHECK ("sessions"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "root_signatures" (
	"id" text PRIMARY KEY NOT NULL,
	"root_kid" text NOT NULL,
	"typ" text NOT NULL,
	"subject" text NOT NULL,
	"token_sha256" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"signed_by" text NOT NULL,
	CONSTRAINT "root_signatures_typ_known" CHECK ("root_signatures"."typ" in ('issuer+jwt', 'revocation+jwt', 'brand+jwt')),
	CONSTRAINT "root_signatures_token_sha256_format" CHECK ("root_signatures"."token_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "root_certificates" ADD CONSTRAINT "root_certificates_root_kid_root_keys_kid_fk" FOREIGN KEY ("root_kid") REFERENCES "public"."root_keys"("kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_certificates" ADD CONSTRAINT "root_certificates_client_id_root_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."root_clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_client_assets" ADD CONSTRAINT "root_client_assets_client_id_root_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."root_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_client_brand_versions" ADD CONSTRAINT "root_client_brand_versions_client_id_root_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."root_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuers" ADD CONSTRAINT "distribution_issuers_root_kid_root_keys_kid_fk" FOREIGN KEY ("root_kid") REFERENCES "public"."root_keys"("kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_signatures" ADD CONSTRAINT "root_signatures_root_kid_root_keys_kid_fk" FOREIGN KEY ("root_kid") REFERENCES "public"."root_keys"("kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_signatures" ADD CONSTRAINT "root_signatures_signed_by_users_id_fk" FOREIGN KEY ("signed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "root_certificates_client_idx" ON "root_certificates" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "root_certificates_issuer_idx" ON "root_certificates" USING btree ("issuer_kid");