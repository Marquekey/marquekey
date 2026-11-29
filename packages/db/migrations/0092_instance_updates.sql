CREATE TABLE "instance_update_state" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"checked_at" timestamp with time zone,
	"available" jsonb,
	"highest_verified" text,
	"failed_checks" integer DEFAULT 0 NOT NULL,
	"host_unit" jsonb,
	CONSTRAINT "instance_update_state_single_row" CHECK ("instance_update_state"."id")
);
--> statement-breakpoint
CREATE TABLE "instance_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"from_version" text NOT NULL,
	"to_version" text NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"step" text,
	"requested_by" text,
	"console_key" text,
	"failure_code" text,
	"failure_message" text,
	"warnings" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"status_updated_at" timestamp with time zone,
	CONSTRAINT "instance_updates_source_known" CHECK ("instance_updates"."source" in ('panel', 'console', 'rollback')),
	CONSTRAINT "instance_updates_status_known" CHECK ("instance_updates"."status" in ('pending', 'running', 'succeeded', 'rolled_back', 'failed')),
	CONSTRAINT "instance_updates_step_known" CHECK ("instance_updates"."step" in ('pulling', 'backing_up', 'migrating', 'started', 'rolling_back')),
	CONSTRAINT "instance_updates_failure_code_known" CHECK ("instance_updates"."failure_code" in ('request_write_failed', 'request_invalid', 'version_unavailable', 'installer_unsigned', 'version_not_newer', 'below_minimum_version', 'postgres_major_changed', 'panel_not_allowed', 'not_enough_space', 'pull_failed', 'image_unsigned', 'backup_failed', 'migration_failed', 'rollback_failed', 'interrupted', 'superseded', 'host_unreachable')),
	CONSTRAINT "instance_updates_warnings_known" CHECK ("instance_updates"."warnings" <@ array['offsite_backup_failed', 'post_steps_failed']::text[]),
	CONSTRAINT "instance_updates_failure_message_length" CHECK (char_length("instance_updates"."failure_message") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "instance_updates" ADD CONSTRAINT "instance_updates_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "instance_updates_one_open" ON "instance_updates" USING btree ((true)) WHERE "instance_updates"."status" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "instance_updates_console_key" ON "instance_updates" USING btree ("console_key");--> statement-breakpoint
CREATE INDEX "instance_updates_created_at" ON "instance_updates" USING btree ("created_at");