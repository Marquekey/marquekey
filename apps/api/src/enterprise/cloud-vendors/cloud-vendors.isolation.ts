import { makeSupportAccessGrant, makeVendorSuspension } from "@marquekey/db/testing/cloud-vendors.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  const { userId } = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  const [suspended] = await ctx.sql`select 1 from vendor_suspensions where vendor_id = ${ctx.tenant.vendorId}`;
  if (!suspended) {
    await makeVendorSuspension(ctx);
  }
  await makeSupportAccessGrant(ctx, { operatorUserId: userId });
}
