import { drizzle } from "drizzle-orm/postgres-js";
import { textOverrides } from "../text-overrides/text-overrides.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type TextOverrideRow = typeof textOverrides.$inferInsert;

export const makeTextOverride = defineFactory<TextOverrideRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "txo_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    key: "store.headline",
    locale: "en",
    value: "Licenses for your team",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(textOverrides).values(row).onConflictDoNothing();
  },
});
