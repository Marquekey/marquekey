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
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_memberships_fk" FOREIGN KEY ("vendor_id","user_id") REFERENCES "public"."memberships"("vendor_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "onboarding_progress_vendor_user" ON "onboarding_progress" USING btree ("vendor_id","user_id");