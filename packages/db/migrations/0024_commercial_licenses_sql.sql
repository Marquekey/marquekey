CREATE OR REPLACE FUNCTION license_commercial_required() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_vendor text;
  target_product text;
  target_mode text;
  target_license text;
BEGIN
  IF TG_TABLE_NAME = 'licenses' THEN
    target_vendor := NEW.vendor_id;
    target_product := NEW.product_id;
    target_mode := NEW.mode;
    target_license := NEW.id;
  ELSE
    target_vendor := OLD.vendor_id;
    target_product := OLD.product_id;
    target_mode := OLD.mode;
    target_license := OLD.license_id;
  END IF;
  IF EXISTS (
    SELECT 1 FROM licenses
     WHERE vendor_id = target_vendor AND product_id = target_product AND mode = target_mode AND id = target_license
  ) AND NOT EXISTS (
    SELECT 1 FROM license_commercial
     WHERE vendor_id = target_vendor AND product_id = target_product AND mode = target_mode
       AND license_id = target_license
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'check_violation', CONSTRAINT = 'license_commercial_required',
      MESSAGE = format('license %s has no commercial terms', target_license);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
INSERT INTO license_commercial (vendor_id, product_id, mode, license_id, channel, support_level_key, currency)
SELECT l.vendor_id, l.product_id, l.mode, l.id, 'sales',
       coalesce((
         SELECT sl.key FROM support_levels sl
          WHERE sl.vendor_id = l.vendor_id AND sl.product_id = l.product_id AND sl.mode = l.mode
            AND sl.archived_at IS NULL
          ORDER BY sl.rank, sl.key LIMIT 1
       ), 'community'),
       coalesce(s.currency, 'usd')
  FROM licenses l
  LEFT JOIN store_settings s ON s.vendor_id = l.vendor_id AND s.product_id = l.product_id AND s.mode = l.mode
ON CONFLICT DO NOTHING;
--> statement-breakpoint
DROP TRIGGER IF EXISTS license_commercial_required ON licenses;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER license_commercial_required AFTER INSERT ON licenses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION license_commercial_required();
--> statement-breakpoint
DROP TRIGGER IF EXISTS license_commercial_required ON license_commercial;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER license_commercial_required AFTER DELETE OR UPDATE OF vendor_id, product_id, mode, license_id
  ON license_commercial DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION license_commercial_required();
