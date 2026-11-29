CREATE TABLE IF NOT EXISTS "request_logs_default" PARTITION OF "request_logs" DEFAULT;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "partition_key_column"(parent regclass) RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE
  key_column text;
BEGIN
  SELECT a.attname INTO key_column
    FROM pg_partitioned_table p
    JOIN pg_attribute a ON a.attrelid = p.partrelid AND a.attnum = p.partattrs[0]
   WHERE p.partrelid = parent;
  IF key_column IS NULL THEN
    RAISE EXCEPTION '% is not partitioned', parent;
  END IF;
  RETURN key_column;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ensure_day_partitions"(parent regclass, days_ahead integer, from_at timestamptz DEFAULT now()) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  default_name text;
  first_day timestamp := date_trunc('day', from_at AT TIME ZONE 'UTC');
  lower_bound timestamptz;
  upper_bound timestamptz;
  child text;
  has_rows boolean;
BEGIN
  SELECT n.nspname, c.relname INTO schema_name, parent_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = parent;
  default_name := parent_name || '_default';
  FOR step IN 0..days_ahead LOOP
    lower_bound := (first_day + make_interval(days => step)) AT TIME ZONE 'UTC';
    upper_bound := (first_day + make_interval(days => step + 1)) AT TIME ZONE 'UTC';
    child := format('%s_%s', parent_name, to_char(first_day + make_interval(days => step), 'YYYYMMDD'));
    CONTINUE WHEN to_regclass(format('%I.%I', schema_name, child)) IS NOT NULL;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I >= $1 AND %I < $2)', schema_name, default_name, key_column, key_column)
      INTO has_rows USING lower_bound, upper_bound;
    IF has_rows THEN
      RAISE NOTICE 'the DEFAULT partition of % has rows of %; no partition is created for that day', parent, child;
      CONTINUE;
    END IF;
    EXECUTE format('CREATE TABLE %I.%I PARTITION OF %I.%I FOR VALUES FROM (%L) TO (%L)', schema_name, child, schema_name, parent_name, lower_bound, upper_bound);
  END LOOP;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "drop_day_partitions_before"(parent regclass, cutoff timestamptz) RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  child record;
  dropped integer := 0;
  day_start timestamptz;
BEGIN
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
