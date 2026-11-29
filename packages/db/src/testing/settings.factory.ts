import { drizzle } from "drizzle-orm/postgres-js";
import { vendorSettings } from "../settings/settings.schema.ts";
import { defineFactory } from "./fixtures.ts";

export type VendorSettingRow = typeof vendorSettings.$inferInsert;

export const makeVendorSetting = defineFactory<VendorSettingRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    key: "events.retentionDays",
    value: 400,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(vendorSettings).values(row).onConflictDoNothing();
  },
});
