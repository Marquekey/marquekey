import { drizzle } from "drizzle-orm/postgres-js";
import { emissionReports } from "../enterprise/emission-reports/emission-reports.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type EmissionReportRow = typeof emissionReports.$inferInsert;

export const makeEmissionReport = defineFactory<EmissionReportRow, { resellerId: string } & Partial<EmissionReportRow>>(
  {
    build: (ctx, overrides) => ({
      id: fixtureId(ctx.random, "erp_"),
      vendorId: ctx.tenant.vendorId,
      productId: ctx.tenant.productId,
      mode: ctx.tenant.mode,
      period: "2025-12",
      token: "fixture-bundle",
      data: {
        generatedAt: "2026-01-01T00:00:00.000Z",
        licenses: { active: 1, suspended: 0, createdInPeriod: 1, endedInPeriod: 0 },
        activations: { active: 1, createdInPeriod: 1 },
        byPlan: [{ plan: "Fixture plan", active: 1, createdInPeriod: 1 }],
        maxUsageObserved: {},
        trials: { started: 0, converted: 0 },
      },
      issuerKid: fixtureId(ctx.random, "rsli_"),
      verifiedAt: new Date("2026-01-01T00:00:00Z"),
      source: "uploaded",
      status: "valid",
      ...overrides,
    }),
    insert: async (ctx, row) => {
      await drizzle(ctx.sql).insert(emissionReports).values(row);
    },
  },
);
