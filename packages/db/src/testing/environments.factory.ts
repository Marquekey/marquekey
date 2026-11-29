import { drizzle } from "drizzle-orm/postgres-js";
import { environments } from "../enterprise/environments/environments.schema.ts";
import { productModes } from "../products/products.schema.ts";
import { storeSettings } from "../store-settings/store-settings.schema.ts";
import { defineFactory } from "./fixtures.ts";

export type EnvironmentRow = typeof environments.$inferInsert;

export const makeEnvironment = defineFactory<EnvironmentRow>({
  build: (ctx, overrides) => {
    const slug = overrides?.slug ?? "staging";
    return {
      vendorId: ctx.tenant.vendorId,
      productId: ctx.tenant.productId,
      slug,
      mode: `e_${slug}`,
      name: "Staging",
      color: "#7c3aed",
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    const db = drizzle(ctx.sql);
    const mode = { vendorId: row.vendorId, productId: row.productId, mode: row.mode };
    await db.insert(productModes).values(mode).onConflictDoNothing();
    await db.insert(storeSettings).values(mode).onConflictDoNothing();
    await db.insert(environments).values(row).onConflictDoNothing();
  },
});
