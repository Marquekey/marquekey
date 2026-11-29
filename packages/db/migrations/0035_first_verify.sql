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
ALTER TABLE "first_verify_metrics" ADD CONSTRAINT "first_verify_metrics_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;