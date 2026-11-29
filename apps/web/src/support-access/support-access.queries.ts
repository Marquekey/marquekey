import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { type Page, pagedQuery, pagePath } from "../infra/paged.ts";

export type GrantState = "pending" | "active" | "ended" | "revoked" | "rejected";

export interface SupportGrant {
  id: string;
  operatorEmail?: string;
  reason: string;
  durationHours: number;
  state: GrantState;
  requestedAt: string;
  approvedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

export const SUPPORT_ACCESS_KEY = ["support-access"] as const;

export const supportGrantsQuery = pagedQuery<SupportGrant>(SUPPORT_ACCESS_KEY, "/v1/cloud/support-access");

export async function countPendingGrants(): Promise<number> {
  let pending = 0;
  let cursor: string | null = null;
  do {
    const page: Page<SupportGrant> = await api("GET", pagePath("/v1/cloud/support-access", cursor));
    pending += page.data.filter((grant) => grant.state === "pending").length;
    cursor = page.nextCursor;
  } while (cursor);
  return pending;
}

export const pendingSupportQuery = queryOptions({
  queryKey: [...SUPPORT_ACCESS_KEY, "pending"],
  queryFn: countPendingGrants,
  retry: false,
  staleTime: 60_000,
});
