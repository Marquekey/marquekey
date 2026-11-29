CREATE TABLE "license_bulk_operations" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"reseller_id" text,
	"status" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"selection" jsonb NOT NULL,
	"action" jsonb NOT NULL,
	"selection_digest" text NOT NULL,
	"license_ids" text[] NOT NULL,
	"preview" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"processed" integer DEFAULT 0 NOT NULL,
	"changed" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "license_bulk_operations_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id"),
	CONSTRAINT "license_bulk_operations_mode" CHECK ("license_bulk_operations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "license_bulk_operations_status_known" CHECK ("license_bulk_operations"."status" in ('previewed', 'pending', 'running', 'completed')),
	CONSTRAINT "license_bulk_operations_actor_type_known" CHECK ("license_bulk_operations"."actor_type" in ('user', 'api_key')),
	CONSTRAINT "license_bulk_operations_selection_digest_format" CHECK ("license_bulk_operations"."selection_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "license_bulk_operations_counts" CHECK ("license_bulk_operations"."processed" >= 0 and "license_bulk_operations"."changed" >= 0 and "license_bulk_operations"."unchanged" >= 0)
);
--> statement-breakpoint
ALTER TABLE "license_bulk_operations" ADD CONSTRAINT "license_bulk_operations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_bulk_operations" ADD CONSTRAINT "license_bulk_operations_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_bulk_operations" ADD CONSTRAINT "license_bulk_operations_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_bulk_operations" ADD CONSTRAINT "license_bulk_operations_resellers_fk" FOREIGN KEY ("vendor_id","product_id","mode","reseller_id") REFERENCES "public"."resellers"("vendor_id","product_id","mode","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "license_bulk_operations_queue" ON "license_bulk_operations" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "license_bulk_operations_vendor" ON "license_bulk_operations" USING btree ("vendor_id","mode","created_at");