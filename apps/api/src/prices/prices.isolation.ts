import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makePrice } from "@marquekey/db/testing/store-pricing.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const plan = await makePlan(ctx);
  await makePrice(ctx, { plan });
}
