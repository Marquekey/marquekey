import { type PlanChangeEffect, planChangeEffectOf } from "@marquekey/platform/cloud-billing/cloud-billing.contract";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

export type Interval = "month" | "year";

interface PlanLimits {
  activeLicenses: number;
  products: number;
  users: number;
  domains: number;
}

export interface PurchasablePlan {
  id: string;
  planKey: string;
  name: string;
  supportLevel: string;
  sla: string;
  limits: PlanLimits;
  hasCustomDomains: boolean;
  hasPoweredBy: boolean;
  prices: { interval: Interval; amount: number }[];
}

export interface VendorBilling {
  hasBilling: boolean;
  hasCustomer: boolean;
  currency: string;
  plan: { id: string; planKey: string; name: string; isManagedByOperator: boolean; since: string | null } | null;
  limits: PlanLimits | null;
  usage: PlanLimits;
  overLimitSince: string | null;
  overLimitGraceEndsAt: string | null;
  noticePercent: number | null;
  status: string;
  readOnlyAt: string | null;
  subscription: {
    status: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    pastDueSince: string | null;
    lastPaymentError: string | null;
    price: { amount: number; interval: Interval } | null;
  } | null;
  plans: PurchasablePlan[];
}

export const BILLING_KEY = ["cloud-billing"] as const;

export const billingQuery = queryOptions({
  queryKey: BILLING_KEY,
  queryFn: () => api<VendorBilling>("GET", "/v1/cloud/billing"),
});

export function changeEffectOf(
  current: { amount: number; interval: Interval } | null,
  selected: PurchasablePlan,
  interval: Interval,
): PlanChangeEffect {
  const next = selected.prices.find((price) => price.interval === interval);
  return next ? planChangeEffectOf(current, next) : "same";
}
