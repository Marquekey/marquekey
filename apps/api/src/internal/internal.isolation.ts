import { productHosts } from "@marquekey/db/product-hosts";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const product = await makeProduct(ctx);
  await drizzle(ctx.sql)
    .insert(productHosts)
    .values({
      id: fixtureId(ctx.random, "host_"),
      vendorId: ctx.tenant.vendorId,
      productId: product.id,
      mode: ctx.tenant.mode,
      host: `h${ctx.random.bytes(6).toString("hex")}.example.com`,
      source: "txt",
      verificationToken: `marquekey-verify=${ctx.random.bytes(18).toString("base64url")}`,
      verifiedAt: new Date("2026-01-01T00:00:00Z"),
    });
}
