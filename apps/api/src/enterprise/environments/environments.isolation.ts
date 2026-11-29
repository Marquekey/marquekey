import { makeEnvironment } from "@marquekey/db/testing/environments.factory";
import { type FixtureContext, withMode } from "@marquekey/db/testing/fixtures";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { seedSigner } from "../../trust/trust.isolation.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  await makeEnvironment(ctx);
  await seedSigner(withMode(ctx, "e_staging"));
}
