ALTER TABLE "vendor_subscriptions" ADD COLUMN "price_amount" integer;--> statement-breakpoint
ALTER TABLE "vendor_subscriptions" ADD COLUMN "price_interval" text;--> statement-breakpoint
ALTER TABLE "vendor_subscriptions" ADD CONSTRAINT "vendor_subscriptions_price_interval_known" CHECK ("vendor_subscriptions"."price_interval" in ('month', 'year'));