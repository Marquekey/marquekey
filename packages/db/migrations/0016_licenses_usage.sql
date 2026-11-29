UPDATE license_keys SET key_hash = encode(sha256(decode(key_hash, 'hex')), 'hex');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "drop_month_partitions_before"(parent regclass, cutoff timestamptz) RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  child record;
  dropped integer := 0;
  month_start timestamptz;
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
CREATE OR REPLACE FUNCTION "ensure_month_partitions_at"(parent regclass, months_ahead integer, from_at timestamptz) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  key_column text := partition_key_column(parent);
  schema_name text;
  parent_name text;
  default_name text;
  first_month timestamp := date_trunc('month', from_at AT TIME ZONE 'UTC');
  lower_bound timestamptz;
  upper_bound timestamptz;
  child text;
  has_rows boolean;
BEGIN
  SELECT n.nspname, c.relname INTO schema_name, parent_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = parent;
  default_name := parent_name || '_default';
  FOR step IN 0..months_ahead LOOP
    lower_bound := (first_month + make_interval(months => step)) AT TIME ZONE 'UTC';
    upper_bound := (first_month + make_interval(months => step + 1)) AT TIME ZONE 'UTC';
    child := format('%s_%s', parent_name, to_char(first_month + make_interval(months => step), 'YYYYMM'));
    CONTINUE WHEN to_regclass(format('%I.%I', schema_name, child)) IS NOT NULL;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I >= $1 AND %I < $2)', schema_name, default_name, key_column, key_column)
      INTO has_rows USING lower_bound, upper_bound;
    IF has_rows THEN
      EXECUTE format('ALTER TABLE %I.%I DETACH PARTITION %I.%I', schema_name, parent_name, schema_name, default_name);
      EXECUTE format('CREATE TABLE %I.%I (LIKE %I.%I INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', schema_name, child, schema_name, parent_name);
      EXECUTE format(
        'WITH moved AS (DELETE FROM %I.%I WHERE %I >= $1 AND %I < $2 RETURNING *) INSERT INTO %I.%I SELECT * FROM moved',
        schema_name, default_name, key_column, key_column, schema_name, child
      ) USING lower_bound, upper_bound;
      EXECUTE format('ALTER TABLE %I.%I ATTACH PARTITION %I.%I FOR VALUES FROM (%L) TO (%L)', schema_name, parent_name, schema_name, child, lower_bound, upper_bound);
      EXECUTE format('ALTER TABLE %I.%I ATTACH PARTITION %I.%I DEFAULT', schema_name, parent_name, schema_name, default_name);
    ELSE
      EXECUTE format('CREATE TABLE %I.%I PARTITION OF %I.%I FOR VALUES FROM (%L) TO (%L)', schema_name, child, schema_name, parent_name, lower_bound, upper_bound);
    END IF;
    PERFORM copy_truncate_triggers(parent_name, child);
  END LOOP;
END
$$;
