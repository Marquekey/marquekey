import { makeApiKey } from "@marquekey/db/testing/api-keys.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeProductRoleGrant, makeRoleDefinition } from "@marquekey/db/testing/roles.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

export async function seed(ctx: FixtureContext) {
  if (ctx.tenant.resellerId !== null) {
    return;
  }
  await makeVendor(ctx);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  const product = await makeProduct(ctx);
  await makeRoleDefinition(ctx);
  const key = await makeApiKey(ctx, { createdBy: owner.userId, scopes: ["licenses:read"] });
  await makeProductRoleGrant(ctx, {
    productId: product.id,
    subjectKind: "api_key",
    subjectId: key.id,
    role: "viewer",
    createdBy: owner.userId,
  });
}
