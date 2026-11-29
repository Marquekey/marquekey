import { drizzle } from "drizzle-orm/postgres-js";
import { firstVerifyMetrics, onboardingProgress } from "../onboarding/onboarding.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type OnboardingProgressRow = typeof onboardingProgress.$inferInsert;

export const makeOnboardingProgress = defineFactory<
  OnboardingProgressRow,
  { userId: string } & Partial<OnboardingProgressRow>
>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "onb_"),
    vendorId: ctx.tenant.vendorId,
    productId: null,
    step: "product",
    startedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(onboardingProgress).values(row).onConflictDoNothing();
  },
});

export type FirstVerifyMetricRow = typeof firstVerifyMetrics.$inferInsert;

export const makeFirstVerifyMetric = defineFactory<FirstVerifyMetricRow, Partial<FirstVerifyMetricRow>>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    source: "selfhosted",
    originAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(firstVerifyMetrics).values(row).onConflictDoNothing();
  },
});
