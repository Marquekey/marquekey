import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStoreSettings } from "@marquekey/db/testing/store-settings.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  await makeStoreSettings(ctx, { portalEnabled: true });
}
