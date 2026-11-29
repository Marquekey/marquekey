import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeSupportLevel } from "@marquekey/db/testing/store-pricing.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  await makeSupportLevel(ctx, { rank: 1 });
}
