ALTER TABLE "test_data_purges" DROP CONSTRAINT "test_data_purges_status_known";--> statement-breakpoint
DROP INDEX "test_data_purges_open";--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD COLUMN "error" text;--> statement-breakpoint
CREATE INDEX "test_data_purges_open" ON "test_data_purges" USING btree ("created_at") WHERE "test_data_purges"."status" in ('pending', 'running');--> statement-breakpoint
ALTER TABLE "test_data_purges" ADD CONSTRAINT "test_data_purges_status_known" CHECK ("test_data_purges"."status" in ('pending', 'running', 'done', 'failed'));