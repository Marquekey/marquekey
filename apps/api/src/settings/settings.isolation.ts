import { settingChanges } from "@marquekey/db/settings";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeVendorSetting } from "@marquekey/db/testing/settings.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  const setting = await makeVendorSetting(ctx);
  await drizzle(ctx.sql)
    .insert(settingChanges)
    .values({
      id: fixtureId(ctx.random, "setc_"),
      scope: "vendor",
      vendorId: ctx.tenant.vendorId,
      key: setting.key,
      old: null,
      new: setting.value,
      actor: owner.userId,
      at: new Date("2026-01-01T00:00:00Z"),
    });
}
