import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeStoreCustomer, makeStoreMagicLink, makeStoreSession } from "@marquekey/db/testing/store-users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const storeCustomer = await makeStoreCustomer(ctx);
  await makeStoreSession(ctx, { storeCustomer });
  await makeStoreMagicLink(ctx, { email: storeCustomer.email });
}
