import type { Db, Tx } from "@marquekey/db";
import { daysBefore } from "@marquekey/platform/time";
import { sql } from "drizzle-orm";
import { instanceSetting } from "../infra/settings.ts";

export interface ActiveLicenses {
  total: number;
  byProduct: Map<string, number>;
}

export async function countActiveLicenses(db: Db | Tx, vendorId: string, now: Date): Promise<ActiveLicenses> {
  const windowDays = await instanceSetting(db, "cloud.activeLicenses.windowDays");
  const since = daysBefore(now, windowDays).toISOString();
  const rows = await db.execute<{ productId: string; total: number }>(sql`
    with active as (
      select d.product_id, d.license_id
      from license_documents d
      where d.vendor_id = ${vendorId} and d.mode = 'live' and d.iat >= ${since}::timestamptz
      union
      select a.product_id, a.license_id
      from activations a
      join licenses l
        on l.vendor_id = a.vendor_id and l.product_id = a.product_id and l.mode = a.mode and l.id = a.license_id
      where a.vendor_id = ${vendorId} and a.mode = 'live' and a.status = 'active'
        and a.last_seen_at >= ${since}::timestamptz and l.status <> 'revoked'
    )
    select product_id as "productId", count(*)::int as total from active group by product_id`);
  const byProduct = new Map(rows.map((row) => [row.productId, row.total]));
  let total = 0;
  for (const count of byProduct.values()) {
    total += count;
  }
  return { total, byProduct };
}
