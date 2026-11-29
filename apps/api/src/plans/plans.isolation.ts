import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makePlan, makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const plan = await makePlan(ctx);
  await makePlanEntitlement(ctx, { plan });
}
