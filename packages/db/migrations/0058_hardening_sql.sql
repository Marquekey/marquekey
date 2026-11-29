DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY['copy_truncate_triggers', 'ensure_month_partitions', 'ensure_month_partitions_at', 'drop_month_partitions_before', 'ensure_day_partitions', 'drop_day_partitions_before', 'partition_key_column'])
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', fn);
  END LOOP;
END $$;
