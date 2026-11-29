CREATE TABLE "request_logs" (
	"id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"product_id" text,
	"mode" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"method" text NOT NULL,
	"route" text NOT NULL,
	"path" text NOT NULL,
	"status" integer NOT NULL,
	"code" text,
	"operation_id" text,
	"duration_ms" integer NOT NULL,
	"credential_kind" text NOT NULL,
	"credential_id" text,
	"instance_jkt" text,
	"request_id" text NOT NULL,
	"request_headers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_body_redacted" jsonb,
	"response_body_redacted" jsonb,
	CONSTRAINT "request_logs_pk" PRIMARY KEY("id","at"),
	CONSTRAINT "request_logs_mode" CHECK ("request_logs"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$' and "request_logs"."mode" <> 'live'),
	CONSTRAINT "request_logs_product_mode" CHECK ("request_logs"."product_id" is null or "request_logs"."mode" is not null),
	CONSTRAINT "request_logs_credential_kind_known" CHECK ("request_logs"."credential_kind" in ('cookie', 'cli', 'api_key', 'instance'))
) PARTITION BY RANGE ("at");
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "request_logs" ADD CONSTRAINT "request_logs_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_logs" ADD CONSTRAINT "request_logs_product_modes_fk" FOREIGN KEY ("vendor_id","product_id","mode") REFERENCES "public"."product_modes"("vendor_id","product_id","mode") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "request_logs_vendor_mode_at" ON "request_logs" USING btree ("vendor_id","mode","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "request_logs_vendor_request" ON "request_logs" USING btree ("vendor_id","request_id");--> statement-breakpoint
CREATE INDEX "events_vendor_request" ON "events" USING btree ("vendor_id","request_id");