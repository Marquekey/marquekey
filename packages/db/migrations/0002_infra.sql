DELETE FROM "idempotency_keys";--> statement-breakpoint
CREATE TABLE "instance_kek" (
	"version" integer PRIMARY KEY NOT NULL,
	"wrapped_dek" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_kek_wrapped_dek_format" CHECK ("instance_kek"."wrapped_dek" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "instance_kek_status_known" CHECK ("instance_kek"."status" in ('active', 'retiring', 'destroyed')),
	CONSTRAINT "instance_kek_version_positive" CHECK ("instance_kek"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ALTER COLUMN "response" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ALTER COLUMN "response" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ALTER COLUMN "status_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD COLUMN "credential" text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "instance_kek_one_active" ON "instance_kek" USING btree ("status") WHERE "instance_kek"."status" = 'active';--> statement-breakpoint
ALTER TABLE "idempotency_keys" DROP CONSTRAINT "idempotency_keys_pk";
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("vendor_id","mode","credential","key");--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_response_format" CHECK ("idempotency_keys"."response" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$');--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_response_status_code" CHECK (("idempotency_keys"."response" is null) = ("idempotency_keys"."status_code" is null));--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_status_code_range" CHECK ("idempotency_keys"."status_code" between 200 and 299);