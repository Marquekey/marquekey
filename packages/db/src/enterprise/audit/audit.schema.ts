import { sql } from "drizzle-orm";
import { boolean, check, date, integer, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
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
  updatedAt,
  vendorRef,
} from "../../columns.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const AUDIT_EXPORT_FORMATS = ["jsonl", "csv"] as const;
export type AuditExportFormat = (typeof AUDIT_EXPORT_FORMATS)[number];

export const AUDIT_EXPORT_STATUSES = ["pending", "ready", "failed", "expired"] as const;
export type AuditExportStatus = (typeof AUDIT_EXPORT_STATUSES)[number];

export const auditSettings = pgTable(
  "audit_settings",
  {
    vendorId: vendorRef().primaryKey(),
    retentionDays: integer("retention_days").notNull(),
    hashChainEnabled: boolean("hash_chain_enabled").notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [tenantFk([t.vendorId], [vendors.id]), check("audit_settings_retention_days", sql`${t.retentionDays} >= 1`)],
);

export const auditChain = pgTable(
  "audit_chain",
  {
    vendorId: vendorRef(),
    day: date("day", { mode: "string" }).notNull(),
    firstEventId: text("first_event_id"),
    lastEventId: text("last_event_id"),
    count: integer("count").notNull(),
    hash: sha256Hex("hash").notNull(),
    prevHash: sha256Hex("prev_hash"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "audit_chain_pk", columns: [t.vendorId, t.day] }),
    tenantFk([t.vendorId], [vendors.id]),
    sha256HexCheck(t.hash),
    sha256HexCheck(t.prevHash),
    check("audit_chain_count", sql`${t.count} >= 0`),
    check(
      "audit_chain_events",
      sql`(${t.count} = 0) = (${t.firstEventId} is null) and (${t.firstEventId} is null) = (${t.lastEventId} is null)`,
    ),
  ],
);

export const auditExports = pgTable(
  "audit_exports",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    filters: jsonb("filters").$type<Record<string, unknown>>().notNull(),
    format: text("format", { enum: AUDIT_EXPORT_FORMATS }).notNull(),
    status: text("status", { enum: AUDIT_EXPORT_STATUSES }).notNull().default("pending"),
    fileSha256: sha256Hex("file_sha256"),
    expiresAt: tstz("expires_at").notNull(),
    requestedBy: text("requested_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.format, AUDIT_EXPORT_FORMATS),
    isOneOf(t.status, AUDIT_EXPORT_STATUSES),
    sha256HexCheck(t.fileSha256),
    check("audit_exports_ready_file", sql`${t.status} <> 'ready' or ${t.fileSha256} is not null`),
  ],
);

export const auditExportParts = pgTable(
  "audit_export_parts",
  {
    vendorId: vendorRef(),
    auditExportId: text("audit_export_id").notNull(),
    seq: integer("seq").notNull(),
    isLast: boolean("is_last").notNull(),
    bytesEnc: encrypted("bytes_enc").notNull(),
  },
  (t) => [
    primaryKey({ name: "audit_export_parts_pk", columns: [t.auditExportId, t.seq] }),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.auditExportId], [auditExports.vendorId, auditExports.id]).onDelete("cascade"),
    encryptedCheck(t.bytesEnc),
    check("audit_export_parts_seq", sql`${t.seq} >= 0`),
  ],
);
