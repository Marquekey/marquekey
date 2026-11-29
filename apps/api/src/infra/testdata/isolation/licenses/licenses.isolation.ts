import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { customerFactory, licenseFactory, vendorFactory } from "../testing/example.factory.ts";

export async function seed(ctx: FixtureContext) {
  await vendorFactory(ctx);
  const customer = await customerFactory(ctx);
  await licenseFactory(ctx, { customer_id: customer.id });
}
