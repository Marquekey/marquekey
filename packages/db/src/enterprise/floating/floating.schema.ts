import { sql } from "drizzle-orm";
import { check, index, pgTable, text, unique } from "drizzle-orm/pg-core";
import { activations } from "../../activations/activations.schema.ts";
import { isOneOf, modeCheck, modeColumn, productRef, tenantFk, tenantKey, tstz, vendorRef } from "../../columns.ts";
import { licenses } from "../../licenses/licenses.schema.ts";
import { productModes, products } from "../../products/products.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const FLOATING_LEASE_KINDS = ["lease", "borrow"] as const;
export type FloatingLeaseKind = (typeof FLOATING_LEASE_KINDS)[number];

export const floatingLeases = pgTable(
  "floating_leases",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    activationId: text("activation_id").notNull(),
    kind: text("kind", { enum: FLOATING_LEASE_KINDS }).notNull(),
    jti: text("jti").notNull(),
    grantedAt: tstz("granted_at").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    releasedAt: tstz("released_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    unique("floating_leases_jti").on(t.jti),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.activationId],
      [activations.vendorId, activations.productId, activations.mode, activations.id],
    ),
    isOneOf(t.kind, FLOATING_LEASE_KINDS),
    check("floating_leases_window", sql`${t.expiresAt} > ${t.grantedAt}`),
    index("floating_leases_pool").on(t.licenseId, t.expiresAt).where(sql`${t.releasedAt} is null`),
    index("floating_leases_activation").on(t.activationId),
  ],
);
