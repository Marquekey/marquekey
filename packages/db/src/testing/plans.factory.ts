import { drizzle } from "drizzle-orm/postgres-js";
import { planEntitlements, plans } from "../plans/plans.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSlug } from "./values.ts";

export type PlanRow = typeof plans.$inferInsert;
export type PlanEntitlementRow = typeof planEntitlements.$inferInsert;

const DAY_SECONDS = 86_400;

export const makePlan = defineFactory<PlanRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "plan_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    slug: fixtureSlug(ctx.random, "plan"),
    name: "Fixture Plan",
    maxActivations: 1,
    documentSeconds: 30 * DAY_SECONDS,
    graceSeconds: 14 * DAY_SECONDS,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(plans).values(row);
  },
});

export const makePlanEntitlement = defineFactory<PlanEntitlementRow, { plan: PlanRow } & Partial<PlanEntitlementRow>>({
  build: (ctx, { plan, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    planId: plan.id,
    kind: "wildcard",
    key: "*",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(planEntitlements).values(row);
  },
});
