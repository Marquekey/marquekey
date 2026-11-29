import { storeSocialProviders } from "@marquekey/db/store-users";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";
import { secretAad } from "./store-social-providers.service.ts";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const { vendorId } = ctx.tenant;
  const secret = `secret-${ctx.random.bytes(12).toString("hex")}`;
  await drizzle(ctx.sql)
    .insert(storeSocialProviders)
    .values({
      vendorId,
      provider: "google",
      clientId: `client-${ctx.random.bytes(6).toString("hex")}`,
      clientSecretEnc: ctx.seal ? await ctx.seal(secret, secretAad(vendorId, "google")) : fixtureSealed(ctx.random),
      enabled: true,
    })
    .onConflictDoNothing();
}
