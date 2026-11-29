import type { FixtureContext } from "./fixtures.ts";
import { makeProduct } from "./products.factory.ts";
import { makeReseller } from "./resellers.factory.ts";
import { makeVendor } from "./vendors.factory.ts";

export async function seedProduct(ctx: FixtureContext): Promise<FixtureContext> {
  await makeVendor(ctx);
  const resellerId = ctx.tenant.resellerId;
  if (resellerId) {
    const [existing] = await ctx.sql<{ productId: string }[]>`
      select product_id as "productId" from resellers where id = ${resellerId}`;
    if (existing) {
      return { ...ctx, tenant: { ...ctx.tenant, productId: existing.productId } };
    }
    await makeProduct(ctx);
    await makeReseller(ctx);
    return ctx;
  }
  await makeProduct(ctx);
  return ctx;
}

export async function seedSharedProduct(base: FixtureContext): Promise<FixtureContext> {
  if (base.tenant.resellerId !== null) {
    return seedProduct(base);
  }
  const [existing] = await base.sql<{ id: string }[]>`
    select id from products where vendor_id = ${base.tenant.vendorId} order by id limit 1`;
  return existing ? { ...base, tenant: { ...base.tenant, productId: existing.id } } : seedProduct(base);
}
