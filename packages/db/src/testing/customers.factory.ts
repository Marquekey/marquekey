import { drizzle } from "drizzle-orm/postgres-js";
import { contacts, customers } from "../customers/customers.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type CustomerRow = typeof customers.$inferInsert;
export type ContactRow = typeof contacts.$inferInsert;

export const makeCustomer = defineFactory<CustomerRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "cus_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    resellerProductId: ctx.tenant.resellerId ? ctx.tenant.productId : null,
    name: "Fixture Customer",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(customers).values(row);
  },
});

export const makeContact = defineFactory<ContactRow, { customer: CustomerRow } & Partial<ContactRow>>({
  build: (ctx, { customer, ...overrides }) => ({
    id: fixtureId(ctx.random, "con_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    customerId: customer.id,
    email: `${ctx.random.bytes(6).toString("hex")}@example.test`,
    locale: "en",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(contacts).values(row);
  },
});
