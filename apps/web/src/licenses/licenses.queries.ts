import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export type LicenseStatus = "active" | "suspended" | "revoked";

export interface Overrides {
  featuresAdd: string[];
  featuresRemove: string[];
  limits: Record<string, number>;
  maxActivations: number | null;
  documentSeconds: number | null;
  graceSeconds: number | null;
}

interface OverLimit {
  limit: string;
  used: number;
  max: number;
}

export interface License {
  id: string;
  productId: string;
  customerId: string;
  resellerId: string | null;
  planId: string;
  status: LicenseStatus;
  suspensionReason: "manual" | "dispute" | "dunning" | "refund" | null;
  term: "fixed" | "subscription" | "perpetual" | "trial";
  contractEndsAt: string | null;
  paidThroughAt: string | null;
  scheduledMaxActivations: number | null;
  revision: number;
  overLimit: OverLimit[] | null;
  overLimitSince: string | null;
  metadata: Record<string, unknown> | null;
  keyPrefix: string | null;
  overrides: Overrides;
  createdAt: string;
  updatedAt: string;
}

interface Effective {
  features: string[];
  limits: Record<string, number>;
  maxActivations: number;
  documentSeconds: number;
  graceSeconds: number;
}

export type LicenseDeleteBlocker =
  | "activations"
  | "orders"
  | "subscriptions"
  | "trials"
  | "usage"
  | "downloads"
  | "simulator_runs";

export interface LicenseDetail extends License {
  deletable: boolean;
  deleteBlockedBy: LicenseDeleteBlocker[];
  effective: Effective | null;
}

export interface LicenseKeySecret {
  license: License;
  licenseKey: string;
}

export interface DocumentPreview {
  claims: Record<string, unknown>;
  src: string;
  lifeSeconds: { online: number; offline: number };
  termsDigest: string;
  issuerActive: boolean;
  clamped: { limit: string; requested: number | null; signed: number }[];
}

interface UsageCounters {
  [key: string]: number;
}

export interface LicenseUsage {
  from: string;
  to: string;
  current: UsageCounters;
  limits: UsageCounters;
  overLimit: OverLimit[];
  maxUsageObserved: UsageCounters;
  activations: {
    activationId: string;
    status: "active" | "deactivated";
    reportedAt: string | null;
    source: "online" | "offline" | null;
    usage: UsageCounters;
  }[];
}

export interface LicenseFilters {
  productId: string | null;
  planId: string;
  customerId: string;
  status: string;
  q: string;
  expiringWithinDays: string;
  overLimit: boolean;
}

export const LICENSES_KEY = ["licenses"] as const;

export const NO_FILTERS: LicenseFilters = {
  productId: null,
  planId: "",
  customerId: "",
  status: "",
  q: "",
  expiringWithinDays: "",
  overLimit: false,
};

function licensesPath(filters: LicenseFilters, limit?: number): string {
  return withQuery("/v1/licenses", {
    productId: filters.productId,
    planId: filters.planId,
    customerId: filters.customerId,
    status: filters.status,
    q: filters.q,
    expiringWithinDays: filters.expiringWithinDays,
    overLimit: filters.overLimit ? "true" : undefined,
    limit,
  });
}

export const licensesQuery = (filters: LicenseFilters) =>
  pagedQuery<License>([...LICENSES_KEY, "list", filters], licensesPath(filters));

export const activeLicensesQuery = (q: string) => licensesQuery({ ...NO_FILTERS, status: "active", q });

export const licenseQuery = (id: string) =>
  queryOptions({
    queryKey: [...LICENSES_KEY, "one", id],
    queryFn: () => api<LicenseDetail>("GET", `/v1/licenses/${id}`),
  });

export const documentQuery = (id: string) =>
  queryOptions({
    queryKey: [...LICENSES_KEY, "document", id],
    queryFn: () => api<DocumentPreview>("GET", `/v1/licenses/${id}/document`),
    retry: false,
  });

export const usageQuery = (id: string) =>
  queryOptions({
    queryKey: [...LICENSES_KEY, "usage", id],
    queryFn: () => api<LicenseUsage>("GET", `/v1/usage/licenses/${id}`),
  });

export interface ListedActivation {
  id: string;
  status: "active" | "deactivated";
  isOffline: boolean;
  lastSeenAt: string;
}

export const activationsQuery = (licenseId: string) =>
  pagedQuery<ListedActivation>([...LICENSES_KEY, "activations", licenseId], `/v1/activations?licenseId=${licenseId}`);

export type UsagePeriodStatus = "open" | "closing" | "billing" | "invoiced" | "exported" | "skipped" | "failed";

export interface UsagePeriod {
  id: string;
  licenseId: string;
  meterId: string;
  meterKey: string;
  meterLabels: Record<string, string>;
  meterUnitLabels: Record<string, string>;
  subscriptionId: string | null;
  startsAt: string;
  endsAt: string;
  status: UsagePeriodStatus;
  billingPath: "renewal_draft" | "separate_invoice" | "final" | null;
  daily: Record<string, number>;
  observedMax: number;
  estimated: boolean;
  included: number;
  prepaidQuantity: number;
  overageUnits: number;
  unitPrice: number | null;
  charge: number | null;
  currency: string;
  overrideValue: number | null;
  overrideReason: string | null;
  disputedAt: string | null;
  disputeMessage: string | null;
  disputeResolvedAt: string | null;
  disputeResolution: string | null;
  holdOnDispute: boolean;
  anomalies: { kind: string; at: string; detail?: Record<string, unknown> }[];
  invoices: { kind: string; stripeInvoiceId: string; stripeAccountId: string; amount: number; units: number }[];
  lateReports: number;
  closedAt: string | null;
}

export interface UsageBreakdown {
  periodId: string;
  meterKey: string;
  activations: { activationId: string; hostname: string | null; peak: number; daily: Record<string, number> }[];
  totalActivations: number;
  lateReports: number;
}

export const breakdownQuery = (periodId: string) =>
  queryOptions({
    queryKey: [...LICENSES_KEY, "breakdown", periodId],
    queryFn: () => api<UsageBreakdown>("GET", `/v1/usage/periods/${periodId}/breakdown`),
  });

export const periodsQuery = (licenseId: string) =>
  pagedQuery<UsagePeriod>(
    [...LICENSES_KEY, "periods", licenseId],
    withQuery("/v1/usage/periods", { license: licenseId, limit: 24 }),
  );
