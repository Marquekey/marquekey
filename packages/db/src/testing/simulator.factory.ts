import { drizzle } from "drizzle-orm/postgres-js";
import { simulatorRuns } from "../simulator/simulator.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";

export type SimulatorRunRow = typeof simulatorRuns.$inferInsert;

export const makeSimulatorRun = defineFactory<SimulatorRunRow, { license: LicenseRow } & Partial<SimulatorRunRow>>({
  build: (ctx, { license, ...overrides }) => ({
    id: fixtureId(ctx.random, "sim_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    licenseId: license.id,
    actorId: fixtureId(ctx.random, "usr_"),
    scenario: "activate",
    instances: 5,
    minutes: 1,
    usageProfile: "constant",
    status: "completed",
    createdAt: new Date("2025-12-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(simulatorRuns).values(row);
  },
});
