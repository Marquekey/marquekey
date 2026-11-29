CREATE OR REPLACE FUNCTION "webhook_enqueue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target record;
  delivery_id text;
  is_enqueued boolean := false;
  reseller_sees_all boolean := NEW."reseller_id" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "resellers" r
     WHERE r."vendor_id" = NEW."vendor_id" AND r."id" = NEW."reseller_id" AND r."vendor_access" = 'full'
  );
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
         OR (w."reseller_id" IS NULL AND reseller_sees_all)
       )
  LOOP
    INSERT INTO "webhook_deliveries" ("id", "vendor_id", "mode", "webhook_id", "event_id", "event_at", "status")
      VALUES ('whd_' || "marquekey_ulid"(), NEW."vendor_id", COALESCE(NEW."mode", 'live'), target."id", NEW."id", NEW."at", 'pending');
    is_enqueued := true;
  END LOOP;
  IF is_enqueued THEN
    PERFORM pg_notify('webhooks', '');
  END IF;
  IF NEW."mode" IS NULL OR NEW."mode" = 'live' THEN
    RETURN NULL;
  END IF;
  FOR target IN
    SELECT s."id"
      FROM "dev_listen_sessions" s
     WHERE s."vendor_id" = NEW."vendor_id"
       AND s."mode" = NEW."mode"
       AND s."ended_at" IS NULL
       AND NEW."action" = ANY (s."events")
       AND (s."product_ids" IS NULL OR NEW."product_id" = ANY (s."product_ids"))
       AND (
         (NEW."reseller_id" IS NULL AND s."reseller_id" IS NULL)
         OR s."reseller_id" = NEW."reseller_id"
         OR (s."reseller_id" IS NULL AND reseller_sees_all)
       )
  LOOP
    delivery_id := 'whd_' || "marquekey_ulid"();
    INSERT INTO "webhook_deliveries" ("id", "vendor_id", "mode", "listen_session_id", "event_id", "event_at", "status")
      VALUES (delivery_id, NEW."vendor_id", NEW."mode", target."id", NEW."id", NEW."at", 'pending');
    PERFORM pg_notify('dev_listen.' || target."id", delivery_id);
  END LOOP;
  RETURN NULL;
END
$$;
