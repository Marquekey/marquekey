import { makeBrandAssignment } from "@marquekey/db/testing/brand-assignments.factory";
import { makeBrand } from "@marquekey/db/testing/brands.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  if (ctx.tenant.resellerId !== null) {
    return;
  }
  const [existing] = await ctx.sql<{ brand_id: string }[]>`
    select brand_id from brand_assignments
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} and locale is null`;
  if (existing) {
    return;
  }
  const brand = await makeBrand(ctx, { isDefault: false });
  await makeBrandAssignment(ctx, { brand });
}
