CREATE TABLE "email_senders" (
	"vendor_id" text PRIMARY KEY NOT NULL,
	"from_address" text NOT NULL,
	"from_name" text,
	"host" text,
	"port" integer,
	"security" text,
	"username" text,
	"password_enc" text,
	"dkim_selector" text,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_senders_security_known" CHECK ("email_senders"."security" in ('tls', 'starttls', 'none')),
	CONSTRAINT "email_senders_password_enc_format" CHECK ("email_senders"."password_enc" ~ '^(v1|v2\.[0-9]+)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
	CONSTRAINT "email_senders_smtp_shape" CHECK (("email_senders"."host" is null) = ("email_senders"."port" is null) and ("email_senders"."host" is null) = ("email_senders"."security" is null)),
	CONSTRAINT "email_senders_credential_shape" CHECK ("email_senders"."username" is not null or "email_senders"."password_enc" is null)
);
--> statement-breakpoint
ALTER TABLE "email_senders" ADD CONSTRAINT "email_senders_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;