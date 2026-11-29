import { pgTable, text } from "drizzle-orm/pg-core";
import { OFFLINE_REQUEST_KINDS, offlineRequests } from "../activations/activations.schema.ts";
import { createdAt, isOneOf, modeCheck, modeColumn, productRef, tenantFk, tenantKey, vendorRef } from "../columns.ts";
import { productModes, products } from "../products/products.schema.ts";
import { storeCustomers } from "../store-users/store-users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const portalOfflineUploads = pgTable(
  "portal_offline_uploads",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    storeCustomerId: text("store_customer_id").notNull(),
    offlineRequestId: text("offline_request_id").notNull(),
    kind: text("kind", { enum: OFFLINE_REQUEST_KINDS }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.mode, t.storeCustomerId],
      [storeCustomers.vendorId, storeCustomers.mode, storeCustomers.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.offlineRequestId],
      [offlineRequests.vendorId, offlineRequests.productId, offlineRequests.mode, offlineRequests.id],
    ),
    isOneOf(t.kind, OFFLINE_REQUEST_KINDS),
  ],
);
