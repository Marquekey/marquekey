import { EVENT_TYPE_PATTERN } from "@marquekey/contracts/webhook";
import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { isOneOf, matches, modeCheck, tenantFk, tstz, vendorRef } from "../columns.ts";
import { productModes } from "../products/products.schema.ts";
import { millisecondKey } from "../sort-key.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const ACTOR_TYPES = ["user", "api_key", "instance", "system", "store_customer", "operator"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];
export const ACTORS_WITH_IP: readonly ActorType[] = ["user", "api_key", "store_customer", "operator"];

export const events = pgTable(
  "events",
  {
    id: text("id").notNull(),
    vendorId: vendorRef(),
    productId: text("product_id"),
    mode: text("mode"),
    at: tstz("at").notNull(),
    actorType: text("actor_type", { enum: ACTOR_TYPES }).notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    licenseId: text("license_id"),
    customerId: text("customer_id"),
    resellerId: text("reseller_id"),
    requestId: text("request_id"),
    ipTruncated: text("ip_truncated"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    primaryKey({ name: "events_pk", columns: [t.id, t.at] }),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    check("events_product_mode", sql`${t.productId} is null or ${t.mode} is not null`),
    isOneOf(t.actorType, ACTOR_TYPES),
    check("events_actor_id", sql`(${t.actorType} = 'system') = (${t.actorId} is null)`),
    matches(t.action, EVENT_TYPE_PATTERN.source),
    index("events_vendor_at").on(t.vendorId, t.at.desc()),
    index("events_vendor_at_ms").on(t.vendorId, millisecondKey(t.at), t.id),
    index("events_vendor_request").on(t.vendorId, t.requestId),
    index("events_vendor_license_at").on(t.vendorId, t.licenseId, t.at),
    index("events_vendor_reseller_at_ms")
      .on(t.vendorId, t.resellerId, millisecondKey(t.at), t.id)
      .where(sql`${t.resellerId} is not null`),
    index("events_data_gin").using("gin", t.data.op("jsonb_path_ops")),
  ],
);
