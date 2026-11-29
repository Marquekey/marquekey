INSERT INTO "plans" ("id", "vendor_id", "product_id", "mode", "slug", "name", "is_system", "sellable", "max_activations", "document_seconds", "grace_seconds", "created_at", "updated_at")
SELECT 'plan_' || upper(substr(md5(random()::text || clock_timestamp()::text || m."product_id" || m."mode"), 1, 26)),
  m."vendor_id", m."product_id", m."mode", 'custom', 'Custom', true, false, 1, 2592000, 1209600, now(), now()
FROM "product_modes" m
WHERE NOT EXISTS (
  SELECT 1 FROM "plans" p
  WHERE p."vendor_id" = m."vendor_id" AND p."product_id" = m."product_id" AND p."mode" = m."mode" AND p."slug" = 'custom'
);
