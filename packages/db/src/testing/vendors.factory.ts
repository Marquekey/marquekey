import { drizzle } from "drizzle-orm/postgres-js";
import { vendors } from "../vendors/vendors.schema.ts";
import { defineFactory } from "./fixtures.ts";
import { fixtureSlug } from "./values.ts";

export type VendorRow = typeof vendors.$inferInsert;

export const makeVendor = defineFactory<VendorRow>({
  build: (ctx, overrides) => ({
    id: ctx.tenant.vendorId,
    name: "Fixture Vendor",
    slug: fixtureSlug(ctx.random, "vendor"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(vendors).values(row).onConflictDoNothing({ target: vendors.id });
  },
});
