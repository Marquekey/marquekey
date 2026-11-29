import { drizzle } from "drizzle-orm/postgres-js";
import { usageAlertRules, usageMeters } from "../meters/meters.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type UsageMeterRow = typeof usageMeters.$inferInsert;
export type UsageAlertRuleRow = typeof usageAlertRules.$inferInsert;

export const makeUsageMeter = defineFactory<UsageMeterRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "mtr_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    key: `seats_${ctx.random.bytes(4).toString("hex")}`,
    labels: { en: "Seats" },
    unitLabels: { en: "seat" },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(usageMeters).values(row);
  },
});

export const makeUsageAlertRule = defineFactory<UsageAlertRuleRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "uar_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    target: "meter",
    key: "seats",
    thresholdPercent: 80,
    notify: "vendor",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(usageAlertRules).values(row);
  },
});
