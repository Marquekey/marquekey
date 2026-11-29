import { defineMessage } from "@marquekey/i18n";
import { AppError } from "../infra/errors.ts";

export interface ImportBlocker {
  code:
    | "unreadable"
    | "newer_version"
    | "has_live_licenses"
    | "stripe_not_connected"
    | "too_many_rows"
    | "id_conflict"
    | "row_invalid"
    | "file_invalid"
    | "product_missing"
    | "key_in_use"
    | "apply_failed"
    | "keygen_unreachable"
    | "keygen_unauthorized"
    | "capability_locked"
    | "limit_reached"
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
  exportId: string | null;
  sourceVendor: string | null;
  schemaVersion: number | null;
  tables: Record<string, { rows: number; skipped: number }>;
  notImported: Record<string, { rows: number; reason: string }>;
  blockers: ImportBlocker[];
  warnings?: Record<string, number>;
  appliedRows?: number;
}

export function importNotFound() {
  return new AppError("not_found", defineMessage("this import does not exist"));
}

export function importInvalid(importId: string, report: ImportReport) {
  if (report.blockers.some((blocker) => blocker.code === "id_conflict")) {
    return new AppError(
      "import_id_conflict",
      defineMessage("records of the file already exist in this instance"),
      {},
      {
        importId,
        report,
      },
    );
  }
  return new AppError(
    "import_invalid",
    defineMessage("the file cannot be imported; read the report"),
    {},
    {
      importId,
      report,
    },
  );
}

export function emptyReport(): ImportReport {
  return { exportId: null, sourceVendor: null, schemaVersion: null, tables: {}, notImported: {}, blockers: [] };
}
