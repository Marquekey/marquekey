import { lowersAnyInForce, versionsStillInForce } from "@marquekey/platform/cloud-plans/cloud-plans.contract";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

export interface PlanVersion {
  id: string;
  maxActiveLicenses: number;
  maxProducts: number;
  maxUsers: number;
  maxDomains: number;
  capabilities: string[];
  limits: Record<string, number>;
  quotas: Record<string, number>;
  poweredBy: boolean;
  customDomains: boolean;
  applies: "immediate" | "next_period";
  effectiveFrom: string;
  announcedAt: string | null;
  isPending: boolean;
}

export interface CatalogPlan {
  id: string;
  planKey: string;
  name: string;
  kind: "standard" | "custom" | "internal";
  isPublic: boolean;
  isSelfService: boolean;
  archivedAt: string | null;
  vendors: number;
  versions: PlanVersion[];
}

export interface PlanCatalog {
  capabilities: string[];
  limitKeys: string[];
  quotaKeys: string[];
  noticeDays: number;
  data: CatalogPlan[];
}

export type PlanVersionInput = Omit<PlanVersion, "id" | "applies" | "effectiveFrom" | "announcedAt" | "isPending">;

export const PLAN_CATALOG_KEY = ["operator-plan-catalog"] as const;

export const planCatalogQuery = queryOptions({
  queryKey: PLAN_CATALOG_KEY,
  queryFn: () => api<PlanCatalog>("GET", "/v1/cloud/operator/billing/plans"),
  retry: false,
});

export function versionInForce(plan: CatalogPlan): PlanVersion | null {
  return plan.versions.find((version) => !version.isPending) ?? null;
}

export function lowersPlan(plan: CatalogPlan, next: PlanVersionInput, now: Date): boolean {
  const newestFirst = plan.versions.map((version) => ({ ...version, effectiveFrom: new Date(version.effectiveFrom) }));
  return lowersAnyInForce(versionsStillInForce(newestFirst, now), next);
}
