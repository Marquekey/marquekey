import { drizzle } from "drizzle-orm/postgres-js";
import { storeSettings } from "../store-settings/store-settings.schema.ts";
import { defineFactory } from "./fixtures.ts";

export type StoreSettingsRow = typeof storeSettings.$inferInsert;

export const makeStoreSettings = defineFactory<StoreSettingsRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    const { vendorId, productId, mode, ...rest } = row;
    await drizzle(ctx.sql)
      .insert(storeSettings)
      .values(row)
      .onConflictDoUpdate({
        target: [storeSettings.vendorId, storeSettings.productId, storeSettings.mode],
        set: { ...rest, updatedAt: rest.updatedAt ?? new Date() },
      });
  },
});
