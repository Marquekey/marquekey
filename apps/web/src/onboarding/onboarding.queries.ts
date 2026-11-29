import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import type { Labels, SaleMode } from "../products/products.queries.ts";

export const ONBOARDING_STEPS = ["product", "catalog", "plans", "sales", "payments"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
export type OnboardingPosition = OnboardingStep | "done";

export interface OnboardingProgress {
  id: string | null;
  step: OnboardingPosition;
  skipped: OnboardingStep[];
  template: string | null;
  testLicenseId: string | null;
  product: { id: string; slug: string; name: string; saleMode: SaleMode; wentLiveAt: string | null } | null;
  startedAt: string | null;
  completedAt: string | null;
  hasCompleted: boolean;
}

export interface StepResult {
  progress: OnboardingProgress;
  skippedSwitches: { switch: string; missing: string[] }[];
}

export interface CatalogTemplate {
  id: string;
  names: Record<string, string>;
  descriptions: Record<string, string>;
  features: { code: string; labels: Record<string, string> }[];
  limits: { code: string; unit: string | null; labels: Record<string, string> }[];
  hasMetadataSchema: boolean;
  suggestedPlan: { code: string; names: Record<string, string>; features: string[]; limits: Record<string, number> };
}

export interface ProductCatalog {
  features: { code: string; labels: Labels; archived: boolean }[];
  limits: { code: string; unit: string | null; labels: Labels; archived: boolean }[];
}

export const ONBOARDING_KEY = ["onboarding"] as const;

export const onboardingQuery = queryOptions({
  queryKey: ONBOARDING_KEY,
  queryFn: () => api<OnboardingProgress>("GET", "/v1/onboarding"),
});

export const templatesQuery = queryOptions({
  queryKey: [...ONBOARDING_KEY, "templates"],
  queryFn: () => api<{ templates: CatalogTemplate[] }>("GET", "/v1/onboarding/templates"),
  staleTime: Number.POSITIVE_INFINITY,
});

export const productCatalogQuery = (productId: string) =>
  queryOptions({
    queryKey: [...ONBOARDING_KEY, "catalog", productId],
    queryFn: () => api<ProductCatalog>("GET", `/v1/products/${productId}/catalog`),
  });

export function pick(texts: Record<string, string | undefined>, locale: string, fallback: string): string {
  return texts[locale] ?? texts[locale.split("-")[0] ?? ""] ?? texts.en ?? fallback;
}
