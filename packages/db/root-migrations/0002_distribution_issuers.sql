CREATE TABLE "distribution_issuers" (
	"kid" text PRIMARY KEY NOT NULL,
	"root_kid" text NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"certificate" text NOT NULL,
	"exp" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "distribution_issuers" ADD CONSTRAINT "distribution_issuers_root_kid_root_keys_kid_fk" FOREIGN KEY ("root_kid") REFERENCES "public"."root_keys"("kid") ON DELETE no action ON UPDATE no action;