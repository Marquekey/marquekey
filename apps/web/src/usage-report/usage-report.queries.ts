import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { downloadFrom } from "../infra/download.ts";
import { withQuery } from "../infra/product-scope.ts";

export interface UsageReport {
  from: string;
  window: number;
  maxMonths: number;
  months: { month: string; currency: string; overageUnits: number; charge: number; invoicedCharge: number }[];
  topLicenses: {
    licenseId: string;
    customerName: string | null;
    productId: string;
    meterKey: string;
    currency: string;
    overageUnits: number;
    charge: number;
  }[];
  anomalies: {
    periodId: string;
    licenseId: string;
    customerName: string | null;
    meterKey: string;
    kind: string;
    at: string;
    detail: Record<string, unknown>;
  }[];
}

const DAY_MS = 86_400_000;

export type ExportFormat = "csv" | "jsonl";

const USAGE_REPORT_KEY = ["usage-report"] as const;

export const usageReportQuery = (mode: string, productId: string | null, months: number | null) =>
  queryOptions({
    queryKey: [...USAGE_REPORT_KEY, mode, productId, months],
    queryFn: () => api<UsageReport>("GET", withQuery("/v1/usage/report", { productId, months })),
    placeholderData: keepPreviousData,
  });

export async function downloadUsageExport(productId: string | null, format: ExportFormat, from: string, to: string) {
  const path = withQuery("/v1/usage/export", {
    productId,
    format,
    from: from ? new Date(`${from}T00:00:00Z`).toISOString() : null,
    to: to ? new Date(new Date(`${to}T00:00:00Z`).getTime() + DAY_MS).toISOString() : null,
  });
  await downloadFrom(path, `usage.${format}`);
}
