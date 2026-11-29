import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeFloatingLease } from "@marquekey/db/testing/floating.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { withSigner } from "../../activations/activations.isolation.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  await withSigner(ctx);
  const plan = await makePlan(ctx, { licensingModel: "floating", maxActivations: 2 });
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  const activation = await makeActivation(ctx, { license });
  await makeFloatingLease(ctx, { license, activation });
}
