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
ALTER TABLE "root_certificates" ADD CONSTRAINT "root_certificates_root_kid_root_keys_kid_fk" FOREIGN KEY ("root_kid") REFERENCES "public"."root_keys"("kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_certificates" ADD CONSTRAINT "root_certificates_client_id_root_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."root_clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_client_assets" ADD CONSTRAINT "root_client_assets_client_id_root_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."root_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "root_client_brand_versions" ADD CONSTRAINT "root_client_brand_versions_client_id_root_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."root_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "root_certificates_client_idx" ON "root_certificates" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "root_certificates_issuer_idx" ON "root_certificates" USING btree ("issuer_kid");