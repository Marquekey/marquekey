ALTER TABLE "roots" DROP CONSTRAINT "roots_server_custody";--> statement-breakpoint
ALTER TABLE "roots" ADD COLUMN "public_key_x" text GENERATED ALWAYS AS (regexp_replace("public_key", '^mk_pub_[a-z]+_', '')) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "roots" ADD COLUMN "certified_subs" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "issuer_certificates_one_scheduled" ON "issuer_certificates" USING btree ("vendor_id","product_id","mode","kid") WHERE "issuer_certificates"."scheduled";--> statement-breakpoint
CREATE UNIQUE INDEX "issuer_keys_one_active" ON "issuer_keys" USING btree ("vendor_id","product_id","mode") WHERE "issuer_keys"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "roots_one_active" ON "roots" USING btree ("vendor_id","product_id","mode") WHERE "roots"."status" = 'active';--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_public_key_x_key" UNIQUE("public_key_x");--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_active_server_key" CHECK ("roots"."status" <> 'active' or "roots"."custody" <> 'server' or "roots"."private_key_enc" is not null);--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_compromised_sealed" CHECK ("roots"."status" <> 'compromised' or "roots"."private_key_enc" is null);--> statement-breakpoint
ALTER TABLE "roots" ADD CONSTRAINT "roots_server_custody" CHECK ("roots"."private_key_enc" is null or "roots"."custody" = 'server');