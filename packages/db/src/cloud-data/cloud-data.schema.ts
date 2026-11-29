import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { memberships } from "../members/members.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const DATA_SCOPES = ["test", "live", "both"] as const;
export type DataScope = (typeof DATA_SCOPES)[number];

export const DATA_EXPORT_STATUSES = ["pending", "running", "ready", "failed", "expired"] as const;
export type DataExportStatus = (typeof DATA_EXPORT_STATUSES)[number];

export const DATA_IMPORT_SOURCES = ["csv", "keygen", "marquekey"] as const;
export type DataImportSource = (typeof DATA_IMPORT_SOURCES)[number];

export const DATA_IMPORT_STATUSES = ["validating", "ready", "applying", "applied", "failed", "expired"] as const;
export type DataImportStatus = (typeof DATA_IMPORT_STATUSES)[number];

export const dataExports = pgTable(
  "data_exports",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    requestedBy: text("requested_by").notNull(),
    status: text("status", { enum: DATA_EXPORT_STATUSES }).notNull(),
    scope: text("scope", { enum: DATA_SCOPES }).notNull(),
    objectKey: text("object_key"),
    sha256: sha256Hex("sha256"),
    keyEnc: encrypted("key_enc"),
    claimedAt: tstz("claimed_at"),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: tstz("expires_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.requestedBy], [memberships.vendorId, memberships.userId], "data_exports_requested_by_fk"),
    isOneOf(t.status, DATA_EXPORT_STATUSES),
    isOneOf(t.scope, DATA_SCOPES),
    sha256HexCheck(t.sha256),
    encryptedCheck(t.keyEnc),
    check("data_exports_key_while_pending", sql`${t.keyEnc} is null or ${t.status} in ('pending', 'running')`),
    check("data_exports_attempts", sql`${t.attempts} >= 0`),
    check(
      "data_exports_ready_shape",
      sql`${t.status} <> 'ready' or (${t.objectKey} is not null and ${t.sha256} is not null)`,
    ),
    index("data_exports_vendor_created").on(t.vendorId, t.createdAt),
    uniqueIndex("data_exports_one_running").on(t.vendorId).where(sql`${t.status} in ('pending', 'running')`),
  ],
);

export const dataImports = pgTable(
  "data_imports",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    source: text("source", { enum: DATA_IMPORT_SOURCES }).notNull(),
    scope: text("scope", { enum: DATA_SCOPES }).notNull(),
    status: text("status", { enum: DATA_IMPORT_STATUSES }).notNull(),
    report: jsonb("report").$type<Record<string, unknown>>(),
    mapping: jsonb("mapping").$type<Record<string, unknown>>(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.createdBy], [memberships.vendorId, memberships.userId], "data_imports_created_by_fk"),
    isOneOf(t.source, DATA_IMPORT_SOURCES),
    isOneOf(t.scope, DATA_SCOPES),
    isOneOf(t.status, DATA_IMPORT_STATUSES),
    index("data_imports_vendor_created").on(t.vendorId, t.createdAt),
  ],
);
