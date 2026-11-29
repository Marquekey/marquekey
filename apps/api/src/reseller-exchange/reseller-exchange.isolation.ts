import { productModes } from "@marquekey/db/products";
import { resellerExchange } from "@marquekey/db/reseller-exchange";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { fixtureHash, fixtureSealed } from "@marquekey/db/testing/values";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { scopeOf } from "../infra/context.ts";
import { exchangeTokenAad } from "./reseller-exchange.service.ts";

const FIXTURE_AT = new Date("2026-01-01T00:00:00Z");

export async function seed(base: FixtureContext) {
  if (base.tenant.resellerId !== null) {
    return;
  }
  const vendorCtx = await seedProduct(base);
  const ctx = { ...vendorCtx, tenant: { ...vendorCtx.tenant, productId: fixtureId(base.random, "prod_") } };
  await makeProduct(ctx);
  const scope = scopeOf(ctx.tenant);
  await drizzle(ctx.sql)
    .update(productModes)
    .set({ packageGeneratedAt: FIXTURE_AT })
    .where(
      and(
        eq(productModes.vendorId, scope.vendorId),
        eq(productModes.productId, scope.productId),
        eq(productModes.mode, scope.mode),
      ),
    );
  const token = `mk_rsx_${fixtureHash(ctx.random)}`;
  await drizzle(ctx.sql)
    .insert(resellerExchange)
    .values({
      ...scope,
      url: "https://licenses.vendor.test",
      tokenEnc: ctx.seal ? await ctx.seal(token, exchangeTokenAad(scope)) : fixtureSealed(ctx.random),
    })
    .onConflictDoNothing();
}
