import { makeAirgapBatch, makeRelay } from "@marquekey/db/testing/airgap.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedProduct } from "@marquekey/db/testing/seed-product";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  await makeAirgapBatch(ctx);
  await makeRelay(ctx);
}
