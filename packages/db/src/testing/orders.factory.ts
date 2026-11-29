import { drizzle } from "drizzle-orm/postgres-js";
import { orders } from "../orders/orders.schema.ts";
import type { CustomerRow } from "./customers.factory.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { StripeConnectionRow } from "./stripe.factory.ts";

export type OrderRow = typeof orders.$inferInsert;

export const makeOrder = defineFactory<
  OrderRow,
  { customer: CustomerRow; connection: StripeConnectionRow } & Partial<OrderRow>
>({
  build: (ctx, { customer, connection, ...overrides }) => ({
    id: fixtureId(ctx.random, "ord_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    kind: "subscription",
    customerId: customer.id,
    terms: {},
    amount: 4_900,
    currency: "usd",
    stripeConnectionId: connection.id,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(orders).values(row);
  },
});
