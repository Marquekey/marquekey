import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { productFactory, vendorFactory, widgetFactory } from "../testing/example.factory.ts";

export async function seed(ctx: FixtureContext) {
  await vendorFactory(ctx);
  await productFactory(ctx);
  await widgetFactory(ctx);
}
