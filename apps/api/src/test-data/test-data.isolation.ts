import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { makeTestDataPurge } from "@marquekey/db/testing/test-data.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  await makeTestDataPurge(ctx);
}
