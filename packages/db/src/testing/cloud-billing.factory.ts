import { drizzle } from "drizzle-orm/postgres-js";
import { vendorSubscriptions } from "../cloud-billing/cloud-billing.schema.ts";
import { defineFactory } from "./fixtures.ts";

export type VendorSubscriptionRow = typeof vendorSubscriptions.$inferInsert;

export const makeVendorSubscription = defineFactory<VendorSubscriptionRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    stripeCustomerId: `cus_${ctx.random.bytes(8).toString("hex")}`,
    stripeSubscriptionId: `sub_${ctx.random.bytes(8).toString("hex")}`,
    status: "active",
    currentPeriodEnd: new Date("2026-02-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql)
      .insert(vendorSubscriptions)
      .values(row)
      .onConflictDoNothing({ target: vendorSubscriptions.vendorId });
  },
});
