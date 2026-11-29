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
DROP INDEX "roots_one_active";--> statement-breakpoint
ALTER TABLE "roots" ADD COLUMN "promoted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "roots" ADD COLUMN "certificates_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_distribution_issuers_fk" FOREIGN KEY ("vendor_id","product_id","mode","kid") REFERENCES "public"."distribution_issuers"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_issuer_certificates" ADD CONSTRAINT "distribution_issuer_certificates_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_reseller_issuers_fk" FOREIGN KEY ("vendor_id","product_id","mode","kid") REFERENCES "public"."reseller_issuers"("vendor_id","product_id","mode","kid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_issuer_certificates" ADD CONSTRAINT "reseller_issuer_certificates_roots_fk" FOREIGN KEY ("vendor_id","product_id","mode","root_id") REFERENCES "public"."roots"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;