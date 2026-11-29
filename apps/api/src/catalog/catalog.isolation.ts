import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import {
  makeProductFeature,
  makeProductLimit,
  makeProductMetadataSchema,
} from "@marquekey/db/testing/products.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  await makeProductFeature(ctx);
  await makeProductLimit(ctx);
  await makeProductMetadataSchema(ctx);
}
