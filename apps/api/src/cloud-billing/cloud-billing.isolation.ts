import { makeVendorSubscription } from "@marquekey/db/testing/cloud-billing.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  await makeVendorSubscription(ctx);
}
