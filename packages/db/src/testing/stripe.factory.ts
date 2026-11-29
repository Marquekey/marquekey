import { drizzle } from "drizzle-orm/postgres-js";
import { stripeConnections, stripeCustomers, stripeEvents } from "../stripe/stripe.schema.ts";
import type { CustomerRow } from "./customers.factory.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSealed } from "./values.ts";

export type StripeConnectionRow = typeof stripeConnections.$inferInsert;
export type StripeCustomerRow = typeof stripeCustomers.$inferInsert;
export type StripeEventRow = typeof stripeEvents.$inferInsert;

export const makeStripeConnection = defineFactory<StripeConnectionRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "stc_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    kind: "api_key",
    accountId: `acct_${ctx.random.bytes(8).toString("hex")}`,
    secretEnc: fixtureSealed(ctx.random),
    webhookEndpointId: `we_${ctx.random.bytes(8).toString("hex")}`,
    webhookSecretEnc: fixtureSealed(ctx.random),
    livemode: ctx.tenant.mode === "live",
    connectedAt: new Date("2025-12-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(stripeConnections).values(row);
  },
});

export const makeStripeCustomer = defineFactory<
  StripeCustomerRow,
  { connection: StripeConnectionRow; customer: CustomerRow } & Partial<StripeCustomerRow>
>({
  build: (ctx, { connection, customer, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    stripeConnectionId: connection.id,
    customerId: customer.id,
    stripeCustomerId: `cus_${ctx.random.bytes(8).toString("hex")}`,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(stripeCustomers).values(row);
  },
});

export const makeStripeEvent = defineFactory<
  StripeEventRow,
  { connection: StripeConnectionRow } & Partial<StripeEventRow>
>({
  build: (ctx, { connection, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    stripeConnectionId: connection.id,
    eventId: `evt_${ctx.random.bytes(8).toString("hex")}`,
    type: "checkout.session.completed",
    result: "applied",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(stripeEvents).values(row);
  },
});
