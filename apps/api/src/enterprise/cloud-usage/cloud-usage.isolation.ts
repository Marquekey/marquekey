import { makeActiveLicenseSnapshot } from "@marquekey/db/testing/cloud-usage.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const [existing] = await ctx.sql`
    select 1 from active_license_snapshots where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId}`;
  if (!existing) {
    await makeActiveLicenseSnapshot(ctx);
  }
}
