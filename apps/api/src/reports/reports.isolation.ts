import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicenseCommercial } from "@marquekey/db/testing/license-commercial.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, {
    plan,
    customer,
    term: "subscription",
    contractEndsAt: new Date("2030-01-01T00:00:00Z"),
  });
  await makeLicenseCommercial(ctx, { license, channel: "sales", priceAmount: 12_000, interval: "P1Y" });
}
