DELETE FROM "instance_recovery_keys" WHERE "status" = 'pending';--> statement-breakpoint
CREATE TABLE "instance_restores" (
	"id" text PRIMARY KEY NOT NULL,
	"backup_id" text NOT NULL,
	"backup_created_at" timestamp with time zone NOT NULL,
	"restored_at" timestamp with time zone NOT NULL,
	"announced_at" timestamp with time zone,
	"trust_reviewed_at" timestamp with time zone,
	"trust_reviewed_by" text,
	CONSTRAINT "instance_restores_reviewed_shape" CHECK (("instance_restores"."trust_reviewed_at" is null) = ("instance_restores"."trust_reviewed_by" is null)),
	CONSTRAINT "instance_restores_backup_before_restore" CHECK ("instance_restores"."backup_created_at" <= "instance_restores"."restored_at")
);
--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" DROP CONSTRAINT "instance_recovery_keys_pending_shape";--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" DROP CONSTRAINT "instance_recovery_keys_confirmed_shape";--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" DROP CONSTRAINT "instance_recovery_keys_pending_private_key_enc_format";--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" DROP CONSTRAINT "instance_recovery_keys_status_known";--> statement-breakpoint
DROP INDEX "instance_recovery_keys_one_pending";--> statement-breakpoint
ALTER TABLE "instance_restores" ADD CONSTRAINT "instance_restores_trust_reviewed_by_users_id_fk" FOREIGN KEY ("trust_reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "instance_restores_one_pending_review" ON "instance_restores" USING btree ((true)) WHERE "instance_restores"."trust_reviewed_at" is null;--> statement-breakpoint
ALTER TABLE "instance_backups" ADD CONSTRAINT "instance_backups_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" ADD CONSTRAINT "instance_recovery_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" DROP COLUMN "pending_private_key_enc";--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" DROP COLUMN "confirmed_at";--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" DROP COLUMN "confirmed_by";--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" ADD CONSTRAINT "instance_recovery_keys_recipient_key" UNIQUE("recipient");--> statement-breakpoint
ALTER TABLE "instance_recovery_keys" ADD CONSTRAINT "instance_recovery_keys_status_known" CHECK ("instance_recovery_keys"."status" in ('active', 'retired'));