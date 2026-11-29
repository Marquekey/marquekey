import { CREDENTIAL_KINDS } from "@marquekey/contracts/primitives";
import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { isOneOf, modeCheck, resellerRef, tenantFk, tstz, vendorRef } from "../columns.ts";
import { productModes } from "../products/products.schema.ts";
import { millisecondKey } from "../sort-key.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const requestLogs = pgTable(
  "request_logs",
  {
    id: text("id").notNull(),
    vendorId: vendorRef(),
    productId: text("product_id"),
    resellerId: resellerRef(),
    licenseId: text("license_id"),
    mode: text("mode").notNull(),
    at: tstz("at").notNull(),
    method: text("method").notNull(),
    route: text("route").notNull(),
    path: text("path").notNull(),
    status: integer("status").notNull(),
    code: text("code"),
    operationId: text("operation_id"),
    durationMs: integer("duration_ms").notNull(),
    credentialKind: text("credential_kind", { enum: CREDENTIAL_KINDS }).notNull(),
    credentialId: text("credential_id"),
    instanceJkt: text("instance_jkt"),
    requestId: text("request_id").notNull(),
    requestHeaders: jsonb("request_headers").$type<Record<string, string>>().notNull().default({}),
    requestBodyRedacted: jsonb("request_body_redacted"),
    responseBodyRedacted: jsonb("response_body_redacted"),
  },
  (t) => [
    primaryKey({ name: "request_logs_pk", columns: [t.id, t.at] }),
    modeCheck(t.mode, { liveAllowed: false }),
    check("request_logs_product_mode", sql`${t.productId} is null or ${t.mode} is not null`),
    isOneOf(t.credentialKind, CREDENTIAL_KINDS),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    index("request_logs_vendor_mode_at").on(t.vendorId, t.mode, t.at.desc()),
    index("request_logs_vendor_mode_at_ms").on(t.vendorId, t.mode, millisecondKey(t.at), t.id),
    index("request_logs_vendor_request").on(t.vendorId, t.requestId),
  ],
);
