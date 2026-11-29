CREATE OR REPLACE FUNCTION "marquekey_ulid"() RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  stamp bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
  random bytea := uuid_send(gen_random_uuid());
  result text := '';
BEGIN
  FOR position IN 1..10 LOOP
    result := substr(alphabet, (stamp % 32)::int + 1, 1) || result;
    stamp := stamp / 32;
  END LOOP;
  FOR position IN 0..15 LOOP
    result := result || substr(alphabet, get_byte(random, position) % 32 + 1, 1);
  END LOOP;
  RETURN result;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "webhook_enqueue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target record;
  is_enqueued boolean := false;
BEGIN
  FOR target IN
    SELECT w."id"
      FROM "webhooks" w
     WHERE w."vendor_id" = NEW."vendor_id"
       AND w."mode" = COALESCE(NEW."mode", 'live')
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
    INSERT INTO "webhook_deliveries" ("id", "vendor_id", "mode", "webhook_id", "event_id", "event_at", "status")
      VALUES ('whd_' || "marquekey_ulid"(), NEW."vendor_id", COALESCE(NEW."mode", 'live'), target."id", NEW."id", NEW."at", 'pending');
    is_enqueued := true;
  END LOOP;
  IF is_enqueued THEN
    PERFORM pg_notify('webhooks', '');
  END IF;
  RETURN NULL;
END
$$;
