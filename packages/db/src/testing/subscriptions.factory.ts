import { drizzle } from "drizzle-orm/postgres-js";
import { stripeCancellations, subscriptions } from "../subscriptions/subscriptions.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";
import type { StripeConnectionRow } from "./stripe.factory.ts";

export type SubscriptionRow = typeof subscriptions.$inferInsert;

export const makeSubscription = defineFactory<
  SubscriptionRow,
  { license: LicenseRow | null; connection: StripeConnectionRow } & Partial<SubscriptionRow>
>({
  build: (ctx, { license, connection, ...overrides }) => ({
    id: fixtureId(ctx.random, "sub_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license?.id ?? null,
    stripeConnectionId: connection.id,
    stripeSubscriptionId: `sub_${ctx.random.bytes(8).toString("hex")}`,
    kind: "license",
    status: "active",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(subscriptions).values(row);
  },
});

export type StripeCancellationRow = typeof stripeCancellations.$inferInsert;

export const makeStripeCancellation = defineFactory<
  StripeCancellationRow,
  { license: LicenseRow | null; connection: StripeConnectionRow } & Partial<StripeCancellationRow>
>({
  build: (ctx, { license, connection, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    stripeConnectionId: connection.id,
    stripeSubscriptionId: `sub_${ctx.random.bytes(8).toString("hex")}`,
    licenseId: license?.id ?? null,
    orderId: null,
    reason: "license_revoked",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(stripeCancellations).values(row);
  },
});
