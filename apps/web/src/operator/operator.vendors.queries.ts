import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";
import type { GrantState } from "../support-access/support-access.queries.ts";

interface VendorSubscription {
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  customerUrl: string;
  subscriptionUrl: string | null;
}

export interface VendorSummary {
  id: string;
  name: string;
  slug: string;
  status: string;
  createdAt: string;
  plan: { planKey: string; name: string; kind: string } | null;
  activeLicenses: number;
  suspension: string | null;
  subscription: VendorSubscription | null;
}

export interface VendorDetail extends VendorSummary {
  assignedBy: string | null;
  overLimitSince: string | null;
  usage: { activeLicenses: number; products: number; users: number; domains: number };
  owners: { userId: string; email: string; name: string }[];
  members: { userId: string; email: string; role: string; isInstanceOperator: boolean }[];
  keys: { version: number; status: string; createdAt: string }[];
  planChanges: { id: string; toPlanId: string; reason: string; actor: string; at: string }[];
  suspensionDetail: { reason: string; note: string | null; blockInstances: boolean; at: string } | null;
  openSupportAccessId: string | null;
}

export interface OperatorEvent {
  id: string;
  at: string;
  action: string;
  actorType: string;
  actorId: string | null;
  data: Record<string, unknown>;
}

export interface OperatorGrant {
  id: string;
  vendorId: string;
  vendorName?: string;
  operatorEmail?: string;
  reason: string;
  durationHours: number;
  state: GrantState;
  requestedAt: string;
  approvedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

export const SUPPORT_RESOURCES = [
  "products",
  "plans",
  "licenses",
  "activations",
  "events",
  "webhook-deliveries",
] as const;
export type SupportResource = (typeof SUPPORT_RESOURCES)[number];

export const OPERATOR_VENDORS_KEY = ["operator-vendors"] as const;
export const OPERATOR_GRANTS_KEY = ["operator-support-grants"] as const;

export const vendorsQuery = (search: string) =>
  pagedQuery<VendorSummary>(
    [...OPERATOR_VENDORS_KEY, "list", search],
    `/v1/cloud/operator/vendors${search ? `?q=${encodeURIComponent(search)}` : ""}`,
  );

export const vendorQuery = (vendorId: string) =>
  queryOptions({
    queryKey: [...OPERATOR_VENDORS_KEY, "detail", vendorId],
    queryFn: () => api<VendorDetail>("GET", `/v1/cloud/operator/vendors/${vendorId}`),
  });

export const operatorPlansQuery = queryOptions({
  queryKey: [...OPERATOR_VENDORS_KEY, "plans"],
  queryFn: () =>
    api<{ data: { id: string; planKey: string; name: string; kind: string }[] }>("GET", "/v1/cloud/operator/plans"),
});

export const vendorEventsQuery = (vendorId: string) =>
  pagedQuery<OperatorEvent>(
    [...OPERATOR_VENDORS_KEY, "events", vendorId],
    `/v1/cloud/operator/vendors/${vendorId}/events`,
  );

export const operatorGrantsQuery = pagedQuery<OperatorGrant>(OPERATOR_GRANTS_KEY, "/v1/cloud/operator/support-access");

export const supportViewQuery = (grantId: string, resource: SupportResource) =>
  pagedQuery<Record<string, unknown>>(
    [...OPERATOR_GRANTS_KEY, "view", grantId, resource],
    `/v1/cloud/operator/support-access/${grantId}/${resource}`,
  );
