import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text } from "drizzle-orm/pg-core";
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
} from "../../columns.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const REPORT_RUN_KINDS = ["cohorts", "trial_funnel", "churn", "mrr_movements"] as const;
export type ReportRunKind = (typeof REPORT_RUN_KINDS)[number];

export const REPORT_RUN_STATUSES = ["pending", "running", "ready", "failed"] as const;
export type ReportRunStatus = (typeof REPORT_RUN_STATUSES)[number];

export const reportRuns = pgTable(
  "report_runs",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    kind: text("kind", { enum: REPORT_RUN_KINDS }).notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull(),
    schedule: text("schedule"),
    recipients: text("recipients").array().notNull().default(sql`'{}'::text[]`),
    status: text("status", { enum: REPORT_RUN_STATUSES }).notNull().default("pending"),
    fileSha256: sha256Hex("file_sha256"),
    bytesEnc: encrypted("bytes_enc"),
    expiresAt: tstz("expires_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.kind, REPORT_RUN_KINDS),
    isOneOf(t.status, REPORT_RUN_STATUSES),
    sha256HexCheck(t.fileSha256),
    encryptedCheck(t.bytesEnc),
    check(
      "report_runs_ready_file",
      sql`${t.status} <> 'ready' or (${t.fileSha256} is not null and ${t.bytesEnc} is not null and ${t.expiresAt} is not null)`,
    ),
  ],
);
