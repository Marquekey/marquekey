import { drizzle } from "drizzle-orm/postgres-js";
import { addons, planStoreTerms, prices, storePlans, supportLevels } from "../store-pricing/store-pricing.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { PlanRow } from "./plans.factory.ts";

export type PriceRow = typeof prices.$inferInsert;
export type PlanStoreTermsRow = typeof planStoreTerms.$inferInsert;
export type StorePlanRow = typeof storePlans.$inferInsert;
export type AddonRow = typeof addons.$inferInsert;
export type SupportLevelRow = typeof supportLevels.$inferInsert;

export const makePrice = defineFactory<PriceRow, { plan: PlanRow } & Partial<PriceRow>>({
  build: (ctx, { plan, ...overrides }) => ({
    id: fixtureId(ctx.random, "prc_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    kind: "plan",
    planId: plan.id,
    monthlyAmount: 4_900,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(prices).values(row);
  },
});

export const makePlanStoreTerms = defineFactory<PlanStoreTermsRow, { plan: PlanRow } & Partial<PlanStoreTermsRow>>({
  build: (ctx, { plan, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    planId: plan.id,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(planStoreTerms).values(row);
  },
});

export const makeStorePlan = defineFactory<StorePlanRow, { plan: PlanRow } & Partial<StorePlanRow>>({
  build: (ctx, { plan, ...overrides }) => ({
    id: fixtureId(ctx.random, "spl_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    planId: plan.id,
    nameLabels: { en: "Fixture store plan" },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(storePlans).values(row);
  },
});

export const makeAddon = defineFactory<AddonRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "add_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    kind: "instances",
    unitOnce: 9_900,
    maxUnits: 10,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(addons).values(row);
  },
});

export const makeSupportLevel = defineFactory<SupportLevelRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "sup_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    key: `level-${ctx.random.bytes(3).toString("hex")}`,
    rank: 0,
    labels: { en: "Fixture support" },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(supportLevels).values(row);
  },
});
