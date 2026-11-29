import { drizzle } from "drizzle-orm/postgres-js";
import { testDataPurges } from "../test-data/test-data.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type TestDataPurgeRow = typeof testDataPurges.$inferInsert;

export const makeTestDataPurge = defineFactory<TestDataPurgeRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "tdp_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode === "live" ? "test" : ctx.tenant.mode,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(testDataPurges).values(row);
  },
});
