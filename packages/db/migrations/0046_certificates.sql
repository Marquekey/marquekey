ALTER TABLE "domain_certificates" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "domain_certificates" ADD COLUMN "renew_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "domain_certificates" ADD CONSTRAINT "domain_certificates_attempts" CHECK ("domain_certificates"."attempts" >= 0);