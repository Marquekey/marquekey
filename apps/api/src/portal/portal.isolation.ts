import { makeOfflineRequest } from "@marquekey/db/testing/activations.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makePortalOfflineUpload } from "@marquekey/db/testing/portal.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStoreCustomer } from "@marquekey/db/testing/store-users.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const storeCustomer = await makeStoreCustomer(ctx);
  const offlineRequest = await makeOfflineRequest(ctx, { uploadedBy: storeCustomer.id });
  await makePortalOfflineUpload(ctx, { storeCustomer, offlineRequest });
}
