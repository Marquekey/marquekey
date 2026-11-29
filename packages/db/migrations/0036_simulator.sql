CREATE TABLE "simulator_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"license_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"scenario" text NOT NULL,
	"instances" integer NOT NULL,
	"minutes" integer NOT NULL,
	"usage_profile" text NOT NULL,
	"status" text NOT NULL,
	"license_key_enc" text,
	"activation_ids" text[] DEFAULT '{}' NOT NULL,
	"summary" jsonb,
	"cancel_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "simulator_runs_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "simulator_runs_mode" CHECK ("simulator_runs"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$' and "simulator_runs"."mode" <> 'live'),
	CONSTRAINT "simulator_runs_status_known" CHECK ("simulator_runs"."status" in ('queued', 'running', 'completed', 'cancelled', 'failed')),
	CONSTRAINT "simulator_runs_scenario_known" CHECK ("simulator_runs"."scenario" in ('activate', 'steady', 'offline', 'server_down')),
	CONSTRAINT "simulator_runs_counts" CHECK ("simulator_runs"."instances" >= 1 and "simulator_runs"."minutes" >= 1),
	CONSTRAINT "simulator_runs_key_while_open" CHECK ("simulator_runs"."license_key_enc" is null or "simulator_runs"."status" in ('queued', 'running')),
	CONSTRAINT "simulator_runs_license_key_enc_format" CHECK ("simulator_runs"."license_key_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_licenses_fk" FOREIGN KEY ("vendor_id","product_id","mode","license_id") REFERENCES "public"."licenses"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_runs" ADD CONSTRAINT "simulator_runs_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "simulator_runs_one_open" ON "simulator_runs" USING btree ("vendor_id") WHERE "simulator_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "simulator_runs_queue" ON "simulator_runs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "simulator_runs_vendor" ON "simulator_runs" USING btree ("vendor_id","mode","created_at");