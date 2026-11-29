import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeTextOverride } from "@marquekey/db/testing/text-overrides.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  await makeTextOverride(ctx);
}
