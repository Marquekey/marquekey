import type { Role } from "@marquekey/platform/roles";
import { sql } from "drizzle-orm";
import { check, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, isOneOf, productRef, tenantFk, tenantKey, tstz, vendorRef } from "../../columns.ts";
import { products } from "../../products/products.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const GRANT_ROLES = ["admin", "developer", "sales", "support", "viewer"] as const satisfies readonly Role[];
export type GrantRole = (typeof GRANT_ROLES)[number];

export const GRANT_SUBJECT_KINDS = ["user", "scim_group", "api_key"] as const;
export type GrantSubjectKind = (typeof GRANT_SUBJECT_KINDS)[number];

export const roleDefinitions = pgTable(
  "role_definitions",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    name: text("name").notNull(),
    description: text("description"),
    permissions: text("permissions").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
    archivedAt: tstz("archived_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    uniqueIndex("role_definitions_vendor_name").on(t.vendorId, sql`lower(${t.name})`),
  ],
);

export const productRoleGrants = pgTable(
  "product_role_grants",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    subjectKind: text("subject_kind", { enum: GRANT_SUBJECT_KINDS }).notNull(),
    subjectId: text("subject_id").notNull(),
    role: text("role", { enum: GRANT_ROLES }),
    customRoleId: text("custom_role_id"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId),
    unique("product_role_grants_subject_product").on(t.vendorId, t.subjectKind, t.subjectId, t.productId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]).onDelete("cascade"),
    tenantFk([t.vendorId, t.customRoleId], [roleDefinitions.vendorId, roleDefinitions.id]),
    isOneOf(t.subjectKind, GRANT_SUBJECT_KINDS),
    isOneOf(t.role, GRANT_ROLES),
    check("product_role_grants_one_role", sql`num_nonnulls(${t.role}, ${t.customRoleId}) = 1`),
    check("product_role_grants_api_key_role", sql`${t.subjectKind} <> 'api_key' or ${t.role} is not null`),
  ],
);
