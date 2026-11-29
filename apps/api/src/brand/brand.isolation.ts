import { makeBrand, makeBrandAsset, makeBrandPaletteToken } from "@marquekey/db/testing/brands.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const [existing] = await ctx.sql<{ id: string }[]>`
    select id from brands
    where vendor_id = ${ctx.tenant.vendorId} and reseller_id is not distinct from ${ctx.tenant.resellerId}`;
  if (existing) {
    return;
  }
  const brand = await makeBrand(ctx);
  await makeBrandAsset(ctx, { brand });
  await makeBrandPaletteToken(ctx, { brand });
}
