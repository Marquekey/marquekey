import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";

export const PROVIDER_KINDS = ["paddle", "lemonsqueezy", "polar"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const PROVIDER_KIND_NAMES: Record<ProviderKind, string> = {
  paddle: "Paddle",
  lemonsqueezy: ["Lemon", "Squeezy"].join(" "),
  polar: "Polar",
};

export type Interval = "P1M" | "P3M" | "P6M" | "P1Y";

export interface PaymentProvider {
  id: string;
  mode: string;
  kind: ProviderKind;
  accountLabel: string;
  environment: "sandbox" | "production";
  status: "active" | "error" | "revoked" | "deleted";
  lastError: string | null;
  hasWebhookEndpoint: boolean;
  connectedAt: string;
  lastSweptAt: string | null;
  deletedAt: string | null;
}

export interface ProviderMapping {
  id: string;
  providerId: string;
  productId: string;
  externalRef: string;
  planId: string;
  instances: number;
  addons: { limit?: Record<string, number> };
  supportLevelKey: string | null;
  interval: Interval | null;
  perpetual: boolean;
  checkoutUrl: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderCatalogItem {
  ref: string;
  name: string;
  interval: Interval | null;
  amount: number | null;
  currency: string | null;
}

export interface LiveProviderSubscription {
  id: string;
  productId: string;
  licenseId: string;
  status: string;
  currentPeriodEnd: string | null;
}

export const PROVIDERS_KEY = ["providers"] as const;

export const providersQuery = (mode: string) =>
  pagedQuery<PaymentProvider>([...PROVIDERS_KEY, "list", mode], "/v1/providers");

export const mappingsQuery = (mode: string, providerId: string) =>
  pagedQuery<ProviderMapping>([...PROVIDERS_KEY, "mappings", mode, providerId], `/v1/providers/${providerId}/mappings`);

export const catalogQuery = (mode: string, providerId: string) =>
  queryOptions({
    queryKey: [...PROVIDERS_KEY, "catalog", mode, providerId],
    queryFn: () => api<{ entries: ProviderCatalogItem[] }>("GET", `/v1/providers/${providerId}/catalog`),
    enabled: false,
    retry: false,
  });
