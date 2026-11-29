CREATE OR REPLACE FUNCTION "events_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_catalog.pg_has_role(
    current_user,
    (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.events'::regclass),
    'USAGE'
  ) THEN
    IF TG_OP = 'TRUNCATE' AND current_setting('marquekey.retention', true) = 'on' THEN
      RETURN NULL;
    END IF;
    IF TG_OP = 'DELETE' AND (
      current_setting('marquekey.retention', true) = 'on'
      OR (current_setting('marquekey.test_purge', true) = 'on' AND OLD."mode" <> 'live')
      OR (
        current_setting('marquekey.vendor_purge', true) = OLD."vendor_id"
        AND EXISTS (SELECT 1 FROM public."vendors" WHERE "id" = OLD."vendor_id" AND "status" = 'deleting')
      )
    ) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'events is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "drop_month_partitions_before"(parent regclass, cutoff timestamptz) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  child record;
  dropped integer := 0;
  month_start timestamptz;
BEGIN
  IF parent = 'public.events'::regclass THEN
    RAISE EXCEPTION 'events is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT n.nspname, c.relname INTO schema_name, parent_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = parent;
  FOR child IN
    SELECT c.relname::text AS name, n.nspname::text AS schema
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE i.inhparent = parent
       AND left(c.relname, length(parent_name) + 1) = parent_name || '_'
       AND substr(c.relname, length(parent_name) + 2) ~ '^[0-9]{6}$'
  LOOP
    month_start := to_date(right(child.name, 6) || '01', 'YYYYMMDD')::timestamp AT TIME ZONE 'UTC';
    IF month_start + interval '1 month' <= cutoff THEN
      EXECUTE format('DROP TABLE %I.%I', child.schema, child.name);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  EXECUTE format('DELETE FROM %I.%I WHERE %I < $1', schema_name, parent_name || '_default', key_column) USING cutoff;
  RETURN dropped;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "drop_day_partitions_before"(parent regclass, cutoff timestamptz) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  child record;
  dropped integer := 0;
  day_start timestamptz;
BEGIN
  IF parent = 'public.events'::regclass THEN
    RAISE EXCEPTION 'events is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT n.nspname, c.relname INTO schema_name, parent_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = parent;
  FOR child IN
    SELECT c.relname::text AS name, n.nspname::text AS schema
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE i.inhparent = parent
       AND left(c.relname, length(parent_name) + 1) = parent_name || '_'
       AND substr(c.relname, length(parent_name) + 2) ~ '^[0-9]{8}$'
  LOOP
    day_start := to_date(right(child.name, 8), 'YYYYMMDD')::timestamp AT TIME ZONE 'UTC';
    IF day_start + interval '1 day' <= cutoff THEN
      EXECUTE format('DROP TABLE %I.%I', child.schema, child.name);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  EXECUTE format('DELETE FROM %I.%I WHERE %I < $1', schema_name, parent_name || '_default', key_column) USING cutoff;
  RETURN dropped;
END
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "drop_month_partitions_before"(regclass, timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "drop_day_partitions_before"(regclass, timestamptz) FROM PUBLIC;
