import { queryOptions } from "@tanstack/react-query";
import type { AppEvent } from "../../events/events.queries.ts";
import { api } from "../../infra/api.ts";
import { downloadFrom } from "../../infra/download.ts";
import { pagedQuery } from "../../infra/paged.ts";
import { pollWhileAny } from "../../infra/poll.ts";
import { withQuery } from "../../infra/product-scope.ts";

export const AUDIT_KEY = ["audit"] as const;

export type AuditFormat = "jsonl" | "csv";

export interface AuditEvent extends AppEvent {
  resellerId: string | null;
}

export interface AuditFilters {
  actorId: string;
  action: string;
  q: string;
  data: string;
  mode: string;
  from: string;
  to: string;
}

export const NO_AUDIT_FILTERS: AuditFilters = { actorId: "", action: "", q: "", data: "", mode: "", from: "", to: "" };

export interface AuditExport {
  id: string;
  format: AuditFormat;
  status: "pending" | "ready" | "failed" | "expired";
  filters: Record<string, unknown>;
  sha256: string | null;
  expiresAt: string;
  requestedBy: string;
  createdAt: string;
}

export const auditExportsPoll = pollWhileAny<AuditExport>((item) => item.status === "pending", 5000);

export interface AuditSettings {
  retentionDays: number;
  hashChainEnabled: boolean;
  communityRetentionDays: number;
  maxRetentionDays: number;
  effectiveRetentionDays: number | null;
  chainLastDay: string | null;
  chainDays: number;
}

export interface ChainVerification {
  ok: boolean;
  from: string | null;
  to: string | null;
  daysChecked: number;
  daysUnverifiable: number;
  brokenDay: string | null;
  reason: "link" | "hash" | "count" | null;
}

function startOfDayIso(date: string): string {
  return date ? new Date(`${date}T00:00:00`).toISOString() : "";
}

function endOfDayIso(date: string): string {
  return date ? new Date(`${date}T23:59:59.999`).toISOString() : "";
}

export function auditParams(filters: AuditFilters) {
  return {
    actorId: filters.actorId.trim(),
    action: filters.action.trim(),
    q: filters.q.trim(),
    data: filters.data.trim(),
    mode: filters.mode,
    from: startOfDayIso(filters.from),
    to: endOfDayIso(filters.to),
  };
}

export const auditSearchQuery = (filters: AuditFilters, enabled: boolean) => ({
  ...pagedQuery<AuditEvent>(
    [...AUDIT_KEY, "search", filters],
    withQuery("/v1/events/search", { ...auditParams(filters), limit: 50 }),
  ),
  enabled,
});

export const auditExportsQuery = pagedQuery<AuditExport>([...AUDIT_KEY, "exports"], "/v1/audit/exports?limit=25");

export const auditSettingsQuery = queryOptions({
  queryKey: [...AUDIT_KEY, "settings"],
  queryFn: () => api<AuditSettings>("GET", "/v1/audit/settings"),
});

export function downloadAuditExport(item: AuditExport): Promise<void> {
  return downloadFrom(`/v1/audit/exports/${item.id}/download`, `marquekey-audit-${item.id}.${item.format}`);
}
