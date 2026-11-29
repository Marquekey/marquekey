ALTER TABLE "test_data_purges" DROP CONSTRAINT "test_data_purges_vendor_product_tk";--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD COLUMN "mode" text DEFAULT 'test' NOT NULL;--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_vendor_product_mode_tk" UNIQUE("vendor_id","product_id","mode","id");--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_mode" CHECK ("test_data_purges"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$' and "test_data_purges"."mode" <> 'live');