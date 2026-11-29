import { domains } from "@marquekey/db/domains";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const label = ctx.random.bytes(6).toString("hex");
  await drizzle(ctx.sql)
    .insert(domains)
    .values({
      id: fixtureId(ctx.random, "dom_"),
      vendorId: ctx.tenant.vendorId,
      hostname: `d${label}.example.com`,
      verificationToken: `marquekey-verify=${ctx.random.bytes(18).toString("base64url")}`,
    });
}
