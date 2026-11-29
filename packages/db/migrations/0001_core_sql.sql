CREATE TABLE IF NOT EXISTS "events_default" PARTITION OF "events" DEFAULT;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "copy_truncate_triggers"(parent text, child text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  trigger_row record;
BEGIN
  FOR trigger_row IN
    SELECT t.tgname::text AS name, t.tgfoid::regproc::text AS function_name
      FROM pg_trigger t
     WHERE t.tgrelid = parent::regclass AND NOT t.tgisinternal AND (t.tgtype & 32) <> 0
  LOOP
    EXECUTE format(
      'CREATE OR REPLACE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION %s()',
      trigger_row.name, child, trigger_row.function_name
    );
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ensure_month_partitions"(parent text, months_ahead integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  key_column text;
  default_child text := parent || '_default';
  first_month timestamp := date_trunc('month', now() AT TIME ZONE 'UTC');
  lower_bound timestamptz;
  upper_bound timestamptz;
  child text;
  has_rows boolean;
BEGIN
  SELECT a.attname INTO key_column
    FROM pg_partitioned_table p
    JOIN pg_attribute a ON a.attrelid = p.partrelid AND a.attnum = p.partattrs[0]
   WHERE p.partrelid = parent::regclass;
  IF key_column IS NULL THEN
    RAISE EXCEPTION '% is not partitioned', parent;
  END IF;
  FOR step IN 0..months_ahead LOOP
    lower_bound := (first_month + make_interval(months => step)) AT TIME ZONE 'UTC';
    upper_bound := (first_month + make_interval(months => step + 1)) AT TIME ZONE 'UTC';
    child := format('%s_%s', parent, to_char(first_month + make_interval(months => step), 'YYYYMM'));
    CONTINUE WHEN to_regclass(child) IS NOT NULL;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE %I >= $1 AND %I < $2)', default_child, key_column, key_column)
      INTO has_rows USING lower_bound, upper_bound;
    IF has_rows THEN
      EXECUTE format('ALTER TABLE %I DETACH PARTITION %I', parent, default_child);
      EXECUTE format('CREATE TABLE %I (LIKE %I INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', child, parent);
      EXECUTE format(
        'WITH moved AS (DELETE FROM %I WHERE %I >= $1 AND %I < $2 RETURNING *) INSERT INTO %I SELECT * FROM moved',
        default_child, key_column, key_column, child
      ) USING lower_bound, upper_bound;
      EXECUTE format('ALTER TABLE %I ATTACH PARTITION %I FOR VALUES FROM (%L) TO (%L)', parent, child, lower_bound, upper_bound);
      EXECUTE format('ALTER TABLE %I ATTACH PARTITION %I DEFAULT', parent, default_child);
    ELSE
      EXECUTE format('CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)', child, parent, lower_bound, upper_bound);
    END IF;
    PERFORM copy_truncate_triggers(parent, child);
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "events_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' AND current_setting('marquekey.retention', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' AND (
    current_setting('marquekey.retention', true) = 'on'
    OR (current_setting('marquekey.test_purge', true) = 'on' AND OLD."mode" <> 'live')
    OR (
      current_setting('marquekey.vendor_purge', true) = OLD."vendor_id"
      AND EXISTS (SELECT 1 FROM "vendors" WHERE "id" = OLD."vendor_id" AND "status" = 'deleting')
    )
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'events is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "events_append_only" BEFORE UPDATE OR DELETE ON "events" FOR EACH ROW EXECUTE FUNCTION "events_append_only"();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "events_no_truncate" BEFORE TRUNCATE ON "events" FOR EACH STATEMENT EXECUTE FUNCTION "events_append_only"();
--> statement-breakpoint
SELECT "copy_truncate_triggers"('events', 'events_default');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "usage_reports_default" PARTITION OF "usage_reports" DEFAULT;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "webhook_enqueue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  target record;
  stamp bigint;
  random bytea;
  delivery_id text;
  is_enqueued boolean := false;
BEGIN
  IF NEW."mode" IS NULL THEN
    RETURN NULL;
  END IF;
  FOR target IN
    SELECT w."id"
      FROM "webhooks" w
     WHERE w."vendor_id" = NEW."vendor_id"
       AND w."mode" = NEW."mode"
       AND w."active"
       AND NEW."action" = ANY (w."events")
       AND (w."product_ids" IS NULL OR NEW."product_id" = ANY (w."product_ids"))
       AND (
         (NEW."reseller_id" IS NULL AND w."reseller_id" IS NULL)
         OR w."reseller_id" = NEW."reseller_id"
         OR (
           w."reseller_id" IS NULL
           AND EXISTS (
             SELECT 1 FROM "resellers" r
              WHERE r."vendor_id" = NEW."vendor_id" AND r."id" = NEW."reseller_id" AND r."vendor_access" = 'full'
           )
         )
       )
  LOOP
    stamp := floor(extract(epoch FROM clock_timestamp()) * 1000);
    delivery_id := '';
    FOR position IN 1..10 LOOP
      delivery_id := substr(alphabet, (stamp % 32)::int + 1, 1) || delivery_id;
      stamp := stamp / 32;
    END LOOP;
    random := uuid_send(gen_random_uuid());
    FOR position IN 0..15 LOOP
      delivery_id := delivery_id || substr(alphabet, get_byte(random, position) % 32 + 1, 1);
    END LOOP;
    INSERT INTO "webhook_deliveries" ("id", "vendor_id", "mode", "webhook_id", "event_id", "event_at", "status")
      VALUES ('whd_' || delivery_id, NEW."vendor_id", NEW."mode", target."id", NEW."id", NEW."at", 'pending');
    is_enqueued := true;
  END LOOP;
  IF is_enqueued THEN
    PERFORM pg_notify('webhooks', '');
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "webhook_enqueue" AFTER INSERT ON "events" FOR EACH ROW EXECUTE FUNCTION "webhook_enqueue"();
