CREATE TABLE "chat_integrations" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"mode" text NOT NULL,
	"provider" text NOT NULL,
	"name" text NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"url_enc" text NOT NULL,
	"url_host" text NOT NULL,
	"event_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"error_code" text,
	"error_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_integrations_vendor_mode_tk" UNIQUE("vendor_id","mode","id"),
	CONSTRAINT "chat_integrations_vendor_id_id" UNIQUE("vendor_id","id"),
	CONSTRAINT "chat_integrations_mode" CHECK ("chat_integrations"."mode" ~ '^(test|live|e_[a-z0-9-]{1,20})$'),
	CONSTRAINT "chat_integrations_provider_known" CHECK ("chat_integrations"."provider" in ('slack', 'discord', 'teams')),
	CONSTRAINT "chat_integrations_url_enc_format" CHECK ("chat_integrations"."url_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "chat_integrations_name_length" CHECK (char_length("chat_integrations"."name") between 1 and 80),
	CONSTRAINT "chat_integrations_error_shape" CHECK (("chat_integrations"."error_code" is null) = ("chat_integrations"."error_at" is null))
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"chat_integration_id" text NOT NULL,
	"notification_event_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"locked_until" timestamp with time zone,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_messages_vendor_tk" UNIQUE("vendor_id","id"),
	CONSTRAINT "chat_messages_status_known" CHECK ("chat_messages"."status" in ('pending', 'sent', 'dead')),
	CONSTRAINT "chat_messages_sent_shape" CHECK (("chat_messages"."status" = 'sent') = ("chat_messages"."sent_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "chat_integrations" ADD CONSTRAINT "chat_integrations_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_chat_integrations_fk" FOREIGN KEY ("vendor_id","chat_integration_id") REFERENCES "public"."chat_integrations"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_notification_events_fk" FOREIGN KEY ("vendor_id","notification_event_id") REFERENCES "public"."notification_events"("vendor_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_integrations_vendor_id_mode_name" ON "chat_integrations" USING btree ("vendor_id","mode","name");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_messages_chat_integration_id_event_id" ON "chat_messages" USING btree ("chat_integration_id","notification_event_id");--> statement-breakpoint
CREATE INDEX "chat_messages_pending" ON "chat_messages" USING btree ("next_attempt_at") WHERE "chat_messages"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "chat_messages_created" ON "chat_messages" USING btree ("vendor_id","created_at");