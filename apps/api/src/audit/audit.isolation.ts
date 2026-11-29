import { makeEvent } from "@marquekey/db/testing/events.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  await makeEvent(ctx, { productId: null, action: "domain.created" });
}
