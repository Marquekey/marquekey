import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeSalesContact } from "@marquekey/db/testing/sales-contacts.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStoreSettings } from "@marquekey/db/testing/store-settings.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  await makeStoreSettings(ctx, { contactSalesEnabled: true });
  await makeSalesContact(ctx);
}
