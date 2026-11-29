ALTER TABLE "instance_kek" DROP CONSTRAINT "instance_kek_status_known";--> statement-breakpoint
ALTER TABLE "vendor_kek" DROP CONSTRAINT "vendor_kek_status_known";--> statement-breakpoint
ALTER TABLE "instance_kek" ADD CONSTRAINT "instance_kek_status_known" CHECK ("instance_kek"."status" in ('active', 'retiring', 'lost', 'destroyed'));--> statement-breakpoint
ALTER TABLE "vendor_kek" ADD CONSTRAINT "vendor_kek_status_known" CHECK ("vendor_kek"."status" in ('active', 'retiring', 'lost', 'destroyed'));