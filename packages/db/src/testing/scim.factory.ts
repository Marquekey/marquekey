import { drizzle } from "drizzle-orm/postgres-js";
import {
  scimGroupMappings,
  scimGroupMembers,
  scimGroups,
  scimTokens,
  scimUsers,
} from "../enterprise/scim/scim.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type ScimTokenRow = typeof scimTokens.$inferInsert;
export type ScimUserRow = typeof scimUsers.$inferInsert;
export type ScimGroupRow = typeof scimGroups.$inferInsert;
export type ScimGroupMemberRow = typeof scimGroupMembers.$inferInsert;
export type ScimGroupMappingRow = typeof scimGroupMappings.$inferInsert;

export const makeScimToken = defineFactory<ScimTokenRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "scim_"),
    vendorId: ctx.tenant.vendorId,
    ssoConnectionId: fixtureId(ctx.random, "sso_"),
    tokenHash: ctx.random.bytes(32).toString("hex"),
    tokenPrefix: `mk_scim_${ctx.random.bytes(2).toString("hex")}`,
    createdBy: fixtureId(ctx.random, "usr_"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(scimTokens).values(row);
  },
});

export const makeScimUser = defineFactory<ScimUserRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "scimu_"),
    vendorId: ctx.tenant.vendorId,
    userId: fixtureId(ctx.random, "usr_"),
    ssoConnectionId: fixtureId(ctx.random, "sso_"),
    externalId: null,
    displayName: "Fixture person",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(scimUsers).values(row);
  },
});

export const makeScimGroup = defineFactory<ScimGroupRow>({
  build: (ctx, overrides) => {
    const id = fixtureId(ctx.random, "scimg_");
    return {
      id,
      vendorId: ctx.tenant.vendorId,
      ssoConnectionId: fixtureId(ctx.random, "sso_"),
      displayName: `Group ${id}`,
      externalId: null,
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(scimGroups).values(row);
  },
});

export const makeScimGroupMember = defineFactory<ScimGroupMemberRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    scimGroupId: fixtureId(ctx.random, "scimg_"),
    userId: fixtureId(ctx.random, "usr_"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(scimGroupMembers).values(row);
  },
});

export const makeScimGroupMapping = defineFactory<ScimGroupMappingRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "scimm_"),
    vendorId: ctx.tenant.vendorId,
    scimGroupId: fixtureId(ctx.random, "scimg_"),
    role: "viewer",
    customRoleId: null,
    productIds: null,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(scimGroupMappings).values(row);
  },
});
