import { drizzle } from "drizzle-orm/postgres-js";
import { supportAccessGrants, vendorSuspensions } from "../cloud-vendors/cloud-vendors.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type VendorSuspensionRow = typeof vendorSuspensions.$inferInsert;
export type SupportAccessGrantRow = typeof supportAccessGrants.$inferInsert;

export const makeVendorSuspension = defineFactory<VendorSuspensionRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    reason: "abuse",
    note: "Fixture suspension",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(vendorSuspensions).values(row);
  },
});

export const makeSupportAccessGrant = defineFactory<
  SupportAccessGrantRow,
  { operatorUserId: string } & Partial<SupportAccessGrantRow>
>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "sag_"),
    vendorId: ctx.tenant.vendorId,
    reason: "Fixture support session",
    durationHours: 8,
    expiresAt: new Date("2026-01-08T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(supportAccessGrants).values(row);
  },
});
