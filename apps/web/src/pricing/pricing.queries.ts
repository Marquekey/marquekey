import { pagedQuery } from "../infra/paged.ts";
import type { Interval } from "../sales/sales.queries.ts";

export type { Interval };

export const PRICING_KEY = ["pricing"] as const;

export interface Price {
  id: string;
  productId: string;
  kind: "plan" | "feature";
  planId: string | null;
  featureKey: string | null;
  monthlyAmount: number;
  onceAmount: number | null;
  archivedAt: string | null;
}

export interface Addon {
  id: string;
  productId: string;
  kind: "limit" | "instances" | "support";
  limitKey: string | null;
  unitMonthly: number | null;
  unitOnce: number | null;
  maxUnits: number;
  requiresFeature: string | null;
  archivedAt: string | null;
}

export interface SupportLevel {
  id: string;
  productId: string;
  slug: string;
  rank: number;
  labels: Record<string, string>;
  monthlyAmount: number | null;
  archivedAt: string | null;
}

export type HiddenReason = "draft" | "plan_archived" | "model_off" | "not_priced";

export interface StorePlan {
  id: string;
  productId: string;
  planId: string;
  nameLabels: Record<string, string>;
  defaultInterval: Interval | null;
  defaultInstances: number;
  isPublished: boolean;
  sortOrder: number;
  contactSalesOnly: boolean;
  isShownInStore: boolean;
  hiddenReason: HiddenReason | null;
}

export interface StoreTerms {
  planId: string;
  allowsOffline: boolean;
  offlineMinInterval: Interval | null;
  includedSupportLevel: string | null;
  perpetualIncludedInstances: number | null;
}

export const pricesQuery = (productId: string) =>
  pagedQuery<Price>([...PRICING_KEY, "prices", productId], `/v1/prices?productId=${productId}&archived=include`);

export const addonsQuery = (productId: string) =>
  pagedQuery<Addon>([...PRICING_KEY, "addons", productId], `/v1/addons?productId=${productId}&archived=include`);

export const supportLevelsQuery = (productId: string) =>
  pagedQuery<SupportLevel>(
    [...PRICING_KEY, "support", productId],
    `/v1/support-levels?productId=${productId}&archived=include`,
  );

export const storePlansQuery = (productId: string) =>
  pagedQuery<StorePlan>([...PRICING_KEY, "presets", productId], `/v1/store-plans?productId=${productId}`);
