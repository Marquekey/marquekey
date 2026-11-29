import { drizzle } from "drizzle-orm/postgres-js";
import { reportRuns } from "../enterprise/reports/reports.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type ReportRunRow = typeof reportRuns.$inferInsert;

export const makeReportRun = defineFactory<ReportRunRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "rpr_"),
    vendorId: ctx.tenant.vendorId,
    kind: "cohorts",
    params: { months: 3, scopeMode: ctx.tenant.mode },
    status: "pending",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(reportRuns).values(row);
  },
});
