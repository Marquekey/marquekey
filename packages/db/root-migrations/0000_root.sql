CREATE TABLE "root_keys" (
	"kid" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"subs" text[] DEFAULT '{}'::text[] NOT NULL,
	"revocation" text,
	"revocation_seq" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "root_keys_public_key_key" UNIQUE("public_key"),
	CONSTRAINT "root_keys_mode_known" CHECK ("root_keys"."mode" in ('test', 'live')),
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
	CONSTRAINT "root_signatures_typ_known" CHECK ("root_signatures"."typ" in ('issuer+jwt', 'revocation+jwt')),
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
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_signatures" ADD CONSTRAINT "root_signatures_root_kid_root_keys_kid_fk" FOREIGN KEY ("root_kid") REFERENCES "public"."root_keys"("kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_signatures" ADD CONSTRAINT "root_signatures_signed_by_users_id_fk" FOREIGN KEY ("signed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;