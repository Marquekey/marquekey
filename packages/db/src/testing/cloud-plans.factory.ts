import { drizzle } from "drizzle-orm/postgres-js";
import { cloudPlans, vendorPlanChanges, vendorPlans } from "../cloud-plans/cloud-plans.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type CloudPlanRow = typeof cloudPlans.$inferInsert;
export type VendorPlanRow = typeof vendorPlans.$inferInsert;
export type VendorPlanChangeRow = typeof vendorPlanChanges.$inferInsert;

export const makeCloudPlan = defineFactory<CloudPlanRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "cpl_"),
    key: `fixture-${ctx.random.bytes(4).toString("hex")}`,
    kind: "standard",
    name: "Fixture Cloud Plan",
    supportLevel: "community",
    sla: "none",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(cloudPlans).values(row);
  },
});

export const makeVendorPlan = defineFactory<VendorPlanRow, { planId: string } & Partial<VendorPlanRow>>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    assignedBy: "signup",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(vendorPlans).values(row);
  },
});

export const makeVendorPlanChange = defineFactory<
  VendorPlanChangeRow,
  { toPlanId: string } & Partial<VendorPlanChangeRow>
>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "vpc_"),
    vendorId: ctx.tenant.vendorId,
    reason: "checkout",
    actor: "system",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(vendorPlanChanges).values(row);
  },
});
