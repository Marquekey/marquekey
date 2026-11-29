import { makeApiKey } from "@marquekey/db/testing/api-keys.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { ensureResellerMember, makeReseller } from "@marquekey/db/testing/resellers.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

async function resellerProductOf(ctx: FixtureContext, resellerId: string) {
  const [existing] = await ctx.sql<{ productId: string }[]>`
    select product_id as "productId" from resellers where id = ${resellerId}`;
  if (existing) {
    return existing.productId;
  }
  await makeProduct(ctx);
  await makeReseller(ctx);
  return ctx.tenant.productId;
}

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  const resellerId = ctx.tenant.resellerId;
  if (resellerId) {
    const keyCtx = { ...ctx, tenant: { ...ctx.tenant, productId: await resellerProductOf(ctx, resellerId) } };
    const member = await ensureResellerMember(ctx.sql, {
      vendorId: ctx.tenant.vendorId,
      resellerId,
      role: "reseller_admin",
    });
    await makeApiKey(keyCtx, { createdBy: null, resellerCreatorId: member.userId, scopes: ["licenses:read"] });
    return;
  }
  const product = await makeProduct(ctx);
  await makeApiKey(ctx, { createdBy: owner.userId, scopes: ["licenses:read"], productIds: [product.id] });
}
