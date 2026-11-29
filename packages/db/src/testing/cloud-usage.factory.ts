import { drizzle } from "drizzle-orm/postgres-js";
import { activeLicenseSnapshots } from "../cloud-usage/cloud-usage.schema.ts";
import { defineFactory } from "./fixtures.ts";

export type ActiveLicenseSnapshotRow = typeof activeLicenseSnapshots.$inferInsert;

export const makeActiveLicenseSnapshot = defineFactory<ActiveLicenseSnapshotRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    day: "2026-01-01",
    activeLicenses: 3,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(activeLicenseSnapshots).values(row);
  },
});
