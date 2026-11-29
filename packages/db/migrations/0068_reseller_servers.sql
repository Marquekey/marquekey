CREATE TABLE "reseller_exchange" (
	"vendor_id" text NOT NULL,
	"product_id" text NOT NULL,
	"mode" text NOT NULL,
	"url" text NOT NULL,
	"token_enc" text NOT NULL,
	"remote_reseller_id" text,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reseller_exchange_pk" PRIMARY KEY("vendor_id","product_id","mode"),
	CONSTRAINT "reseller_exchange_mode" CHECK ("reseller_exchange"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "reseller_exchange_token_enc_format" CHECK ("reseller_exchange"."token_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
ALTER TABLE "product_modes" ADD COLUMN "package_generated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reseller_exchange" ADD CONSTRAINT "reseller_exchange_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_exchange" ADD CONSTRAINT "reseller_exchange_products_fk" FOREIGN KEY ("vendor_id","product_id") REFERENCES "public"."products"("vendor_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_exchange" ADD CONSTRAINT "reseller_exchange_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "resellers_exchange_token_hash" ON "resellers" USING btree ("exchange_token_hash") WHERE "resellers"."exchange_token_hash" is not null;