import { drizzle } from "drizzle-orm/postgres-js";
import { productRoleGrants, roleDefinitions } from "../enterprise/roles/roles.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { tenantUserId } from "./users.factory.ts";

export type RoleDefinitionRow = typeof roleDefinitions.$inferInsert;
export type ProductRoleGrantRow = typeof productRoleGrants.$inferInsert;

export const makeRoleDefinition = defineFactory<RoleDefinitionRow>({
  build: (ctx, overrides) => {
    const id = fixtureId(ctx.random, "crl_");
    return {
      id,
      vendorId: ctx.tenant.vendorId,
      name: `Role ${id}`,
      permissions: ["customers:manage=read", "licenses:manage=read", "licenses:operate=full"],
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(roleDefinitions).values(row);
  },
});

export const makeProductRoleGrant = defineFactory<ProductRoleGrantRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "prg_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    subjectKind: "user",
    subjectId: tenantUserId(ctx.tenant.vendorId, "viewer"),
    role: "sales",
    customRoleId: null,
    createdBy: tenantUserId(ctx.tenant.vendorId, "owner"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(productRoleGrants).values(row);
  },
});
