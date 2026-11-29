import { ApiError } from "@marquekey/ui/api-error.ts";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";

export type DataScope = "test" | "live" | "both";

export interface DataExport {
  id: string;
  status: "pending" | "running" | "ready" | "failed" | "expired";
  scope: DataScope;
  sha256: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface ImportBlocker {
  code:
    | "unreadable"
    | "newer_version"
    | "has_live_licenses"
    | "stripe_not_connected"
    | "too_many_rows"
    | "id_conflict"
    | "row_invalid"
    | "capability_locked"
    | "limit_reached"
    | "file_invalid"
    | "product_missing"
    | "key_in_use"
    | "apply_failed"
    | "keygen_unreachable"
    | "keygen_unauthorized"
    | "more_issues";
  detail?: string;
  table?: string;
  ids?: string[];
  rows?: number;
  line?: number;
  field?: string;
  ref?: string;
}

export interface ImportReport {
  exportId?: string | null;
  sourceVendor?: string | null;
  tables?: Record<string, { rows: number; skipped: number }>;
  notImported?: Record<string, { rows: number; reason: string }>;
  blockers?: ImportBlocker[];
  appliedRows?: number;
}

export type ImportSource = "marquekey" | "csv" | "keygen";

export interface DataImport {
  id: string;
  source?: ImportSource;
  status: "validating" | "ready" | "applying" | "applied" | "failed" | "expired";
  report: ImportReport;
  createdAt: string;
}

export interface VendorMove {
  status: string;
  url: string | null;
  movedAt: string | null;
  hasChangedSource: boolean;
  pendingActivations: number;
  finalExport: DataExport | null;
}

export type SecretKey = { passphrase: string } | { recipient: string } | { identity: string };

export const EXPORTS_KEY = ["data-exports"] as const;
export const MOVE_KEY = ["vendor-move"] as const;

export const exportsQuery = pagedQuery<DataExport>(EXPORTS_KEY, "/v1/cloud/exports");

export const moveQuery = queryOptions({
  queryKey: MOVE_KEY,
  queryFn: () => api<VendorMove>("GET", "/v1/cloud/vendor/move"),
  retry: false,
});

export function downloadUrl(exportId: string) {
  return `/v1/cloud/exports/${exportId}/download`;
}

export const CSV_TEMPLATE_URL = "/v1/cloud/import-templates/csv";

export function uploadImport(form: FormData): Promise<DataImport> {
  return api<DataImport>("POST", "/v1/cloud/imports", form);
}

export function reportOf(error: unknown): ImportReport | null {
  if (!(error instanceof ApiError)) {
    return null;
  }
  const report = (error.problem as { report?: unknown }).report;
  return typeof report === "object" && report !== null ? (report as ImportReport) : null;
}
