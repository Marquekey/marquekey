import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, isOneOf, modeCheck, tenantFk, tenantKey, tstz, vendorRef } from "../columns.ts";
import { products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const TEST_DATA_PURGE_STATUSES = ["pending", "running", "done", "failed"] as const;
export type TestDataPurgeStatus = (typeof TEST_DATA_PURGE_STATUSES)[number];
export const OPEN_TEST_DATA_PURGE_STATUSES = ["pending", "running"] as const satisfies readonly TestDataPurgeStatus[];

export const testDataPurges = pgTable(
  "test_data_purges",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: text("product_id"),
    mode: text("mode").notNull().default("test"),
    requestedBy: text("requested_by"),
    status: text("status", { enum: TEST_DATA_PURGE_STATUSES }).notNull().default("pending"),
    step: text("step"),
    carry: jsonb("carry").$type<Record<string, string[]>>().notNull().default({}),
    deleted: jsonb("deleted").$type<Record<string, number>>().notNull().default({}),
    error: text("error"),
    createdAt: createdAt(),
    finishedAt: tstz("finished_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]).onDelete("cascade"),
    modeCheck(t.mode, { liveAllowed: false }),
    isOneOf(t.status, TEST_DATA_PURGE_STATUSES),
    check("test_data_purges_finished", sql`(${t.status} = 'done') = (${t.finishedAt} is not null)`),
    index("test_data_purges_open").on(t.createdAt).where(sql`${t.status} in ('pending', 'running')`),
  ],
);
