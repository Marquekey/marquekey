import { index, pgTable, text } from "drizzle-orm/pg-core";
import { activations } from "../activations/activations.schema.ts";
import {
  bothOrNeither,
  createdAt,
  expiresAfterCreation,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { licenses } from "../licenses/licenses.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const ACTIVATION_LINK_CREATOR_KINDS = ["user", "store_customer"] as const;
export type ActivationLinkCreatorKind = (typeof ACTIVATION_LINK_CREATOR_KINDS)[number];

export const activationLinks = pgTable(
  "activation_links",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    licenseId: text("license_id").notNull(),
    codeHash: sha256Hex("code_hash").notNull().unique("activation_links_code_hash_key"),
    createdByKind: text("created_by_kind", { enum: ACTIVATION_LINK_CREATOR_KINDS }).notNull(),
    createdBy: text("created_by").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    redeemedAt: tstz("redeemed_at"),
    activationId: text("activation_id"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId, t.activationId],
      [activations.vendorId, activations.productId, activations.mode, activations.licenseId, activations.id],
    ),
    isOneOf(t.createdByKind, ACTIVATION_LINK_CREATOR_KINDS),
    sha256HexCheck(t.codeHash),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    bothOrNeither(t.redeemedAt, t.activationId),
    index("activation_links_license").on(t.vendorId, t.productId, t.mode, t.licenseId),
  ],
);
