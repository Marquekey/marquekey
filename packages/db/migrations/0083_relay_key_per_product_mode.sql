ALTER TABLE "relays" DROP CONSTRAINT "relays_public_key";--> statement-breakpoint
ALTER TABLE "relays" ADD CONSTRAINT "relays_public_key" UNIQUE("vendor_id","product_id","mode","public_key");