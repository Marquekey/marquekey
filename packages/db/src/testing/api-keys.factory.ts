import { drizzle } from "drizzle-orm/postgres-js";
import { apiKeys } from "../api-keys/api-keys.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { ensureTenantMember, tenantUserId } from "./users.factory.ts";
import { fixtureHash } from "./values.ts";

export type ApiKeyRow = typeof apiKeys.$inferInsert;

export const makeApiKey = defineFactory<ApiKeyRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "key_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    resellerProductId: ctx.tenant.resellerId ? ctx.tenant.productId : null,
    productIds: ctx.tenant.resellerId ? [ctx.tenant.productId] : null,
    name: "Fixture key",
    keyHash: fixtureHash(ctx.random),
    keyPrefix: `mk_sk_${ctx.tenant.mode === "live" ? "live" : "test"}_`,
    scopes: [],
    createdBy: ctx.tenant.resellerId ? null : tenantUserId(ctx.tenant.vendorId, "owner"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    if (row.createdBy === tenantUserId(row.vendorId, "owner")) {
      await ensureTenantMember(ctx.sql, { vendorId: row.vendorId, role: "owner" });
    }
    await drizzle(ctx.sql).insert(apiKeys).values(row);
  },
});
