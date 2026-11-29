import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "developer" });
}
