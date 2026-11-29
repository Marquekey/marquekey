import { drizzle } from "drizzle-orm/postgres-js";
import { paymentLinks } from "../payment-links/payment-links.schema.ts";
import type { ContactRow, CustomerRow } from "./customers.factory.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureHash } from "./values.ts";

export type PaymentLinkRow = typeof paymentLinks.$inferInsert;

export const makePaymentLink = defineFactory<
  PaymentLinkRow,
  { customer: CustomerRow; contact: ContactRow } & Partial<PaymentLinkRow>
>({
  build: (ctx, { customer, contact, ...overrides }) => ({
    id: fixtureId(ctx.random, "pl_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    tokenHash: fixtureHash(ctx.random),
    customerId: customer.id,
    contactId: contact.id,
    quote: {},
    createdAt: new Date("2025-12-01T00:00:00Z"),
    expiresAt: new Date("2025-12-31T00:00:00Z"),
    createdBy: fixtureId(ctx.random, "usr_"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(paymentLinks).values(row);
  },
});
