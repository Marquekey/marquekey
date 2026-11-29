CREATE TABLE "usage_rollup_cursors" (
	"vendor_id" text NOT NULL,
	"received_through" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_rollup_cursors_pk" PRIMARY KEY("vendor_id")
);
--> statement-breakpoint
ALTER TABLE "usage_rollup_cursors" ADD CONSTRAINT "usage_rollup_cursors_vendors_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;