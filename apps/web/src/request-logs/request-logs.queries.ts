import type { RequestLogDetail, RequestLogSummary } from "@marquekey/platform/request-logs/request-logs.contract";
import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";

export type { RequestLogDetail, RequestLogSummary };

export interface RequestLogFilters {
  statusClass: string;
  route: string;
  credentialKind: string;
  licenseId: string;
  instanceJkt: string;
}

export const NO_FILTERS: RequestLogFilters = {
  statusClass: "",
  route: "",
  credentialKind: "",
  licenseId: "",
  instanceJkt: "",
};

const REQUEST_LOGS_KEY = ["request-logs"] as const;

export function requestLogsPath(filters: RequestLogFilters): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    const trimmed = value.trim();
    if (trimmed !== "") {
      query.set(name, trimmed);
    }
  }
  const text = query.toString();
  return text === "" ? "/v1/dev/request-logs" : `/v1/dev/request-logs?${text}`;
}

export const requestLogsQuery = (mode: Mode, filters: RequestLogFilters) =>
  pagedQuery<RequestLogSummary>([...REQUEST_LOGS_KEY, mode, filters], requestLogsPath(filters));

export const requestLogQuery = (id: string | null) =>
  queryOptions({
    queryKey: [...REQUEST_LOGS_KEY, "detail", id],
    queryFn: () => api<RequestLogDetail>("GET", `/v1/dev/request-logs/${id}`),
    enabled: id !== null,
  });

export const requestLogsRetentionQuery = (mode: Mode) =>
  queryOptions({
    queryKey: [...REQUEST_LOGS_KEY, "retention"],
    queryFn: () => api<{ retentionDays: number }>("GET", "/v1/dev/request-logs-retention"),
    enabled: mode !== "live",
  });
