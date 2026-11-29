ALTER TABLE "trials" DROP CONSTRAINT "trials_instance_jkt_instance_public_key";--> statement-breakpoint
ALTER TABLE "trials" DROP CONSTRAINT "trials_instance_jkt_nonce_hash";--> statement-breakpoint
ALTER TABLE "trials" DROP CONSTRAINT "trials_source_known";--> statement-breakpoint
ALTER TABLE "trials" DROP CONSTRAINT "trials_instance_source";--> statement-breakpoint
ALTER TABLE "trials" ALTER COLUMN "store_customer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "trials" ADD COLUMN "ending_noticed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_store_customer_source" CHECK (("trials"."source" = 'sales') = ("trials"."store_customer_id" is null));--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_request_source" CHECK (("trials"."source" = 'instance') = ("trials"."instance_public_key" is not null and "trials"."nonce_hash" is not null));--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_instance_key" CHECK ("trials"."instance_public_key" is null or "trials"."instance_jkt" is not null);--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_source_known" CHECK ("trials"."source" in ('instance', 'store', 'sales'));--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_instance_source" CHECK ("trials"."source" <> 'store' or "trials"."instance_jkt" is null);