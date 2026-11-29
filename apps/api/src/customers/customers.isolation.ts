import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const customer = await makeCustomer(ctx);
  await makeContact(ctx, { customer });
}
