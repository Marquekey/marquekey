import { drizzle } from "drizzle-orm/postgres-js";
import { salesContacts } from "../sales-contacts/sales-contacts.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type SalesContactRow = typeof salesContacts.$inferInsert;

export const makeSalesContact = defineFactory<SalesContactRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "slc_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    email: `${ctx.random.bytes(6).toString("hex")}@example.test`,
    name: "Fixture Buyer",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(salesContacts).values(row);
  },
});
