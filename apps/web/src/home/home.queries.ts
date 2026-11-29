import { queryOptions } from "@tanstack/react-query";
import type { AppEvent } from "../events/events.queries.ts";
import { api } from "../infra/api.ts";
import type { Page } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

const HOME_KEY = ["home"] as const;
export const COUNT_CEILING = 50;
export const DAYS_SHOWN = 7;

export interface Count {
  count: number;
  hasMore: boolean;
}

function countQuery(name: string, path: string, productId: string | null, extra: Record<string, string>) {
  return queryOptions({
    queryKey: [...HOME_KEY, name, path, productId, extra],
    queryFn: async (): Promise<Count> => {
      const page = await api<Page<unknown>>("GET", withQuery(path, { productId, ...extra, limit: COUNT_CEILING }));
      return { count: page.data.length, hasMore: page.nextCursor !== null };
    },
  });
}

export const activeLicensesQuery = (productId: string | null) =>
  countQuery("active", "/v1/licenses", productId, { status: "active" });

export const expiringLicensesQuery = (productId: string | null) =>
  countQuery("expiring", "/v1/licenses", productId, { status: "active", expiringWithinDays: "30" });

export const overLimitLicensesQuery = (productId: string | null) =>
  countQuery("over", "/v1/licenses", productId, { overLimit: "true" });

export const recentActivationsQuery = (productId: string | null, since: string) =>
  queryOptions({
    queryKey: [...HOME_KEY, "activations", productId, since],
    queryFn: () =>
      api<Page<AppEvent>>("GET", withQuery("/v1/events", { productId, action: "activation.created", from: since })),
  });

export function perDay(events: readonly { at: string }[], days: number, now: Date): { day: string; count: number }[] {
  const buckets = new Map<string, number>();
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    buckets.set(new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10), 0);
  }
  for (const event of events) {
    const day = event.at.slice(0, 10);
    if (buckets.has(day)) {
      buckets.set(day, (buckets.get(day) ?? 0) + 1);
    }
  }
  return [...buckets].map(([day, count]) => ({ day, count }));
}

export interface RevenueSummary {
  estimate: true;
  totals: { currency: string; licenses: number; arr: number; mrr: number }[];
  failedPayments: number;
  renewalsThisMonth: number;
}

export interface TrialsSummary {
  totals: { active: number; started: number; converted: number; conversionRate: number | null };
}

export const revenueSummaryQuery = (productId: string | null) =>
  queryOptions({
    queryKey: [...HOME_KEY, "revenue", productId],
    queryFn: () => api<RevenueSummary>("GET", withQuery("/v1/reports/revenue", { productId })),
  });

export const trialsSummaryQuery = (productId: string | null) =>
  queryOptions({
    queryKey: [...HOME_KEY, "trials", productId],
    queryFn: () => api<TrialsSummary>("GET", withQuery("/v1/reports/trials", { productId })),
  });
