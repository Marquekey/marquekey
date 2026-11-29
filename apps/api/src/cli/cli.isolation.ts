import { makeCliLogin } from "@marquekey/db/testing/cli.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  await makeCliLogin(ctx);
}
