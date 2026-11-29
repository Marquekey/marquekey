import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeSimulatorRun } from "@marquekey/db/testing/simulator.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  if (ctx.tenant.mode !== "test") {
    return;
  }
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  await makeSimulatorRun(ctx, { license, status: ctx.tenant.resellerId === null ? "queued" : "completed" });
}
