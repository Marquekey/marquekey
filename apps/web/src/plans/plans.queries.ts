import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";
import type { Labels } from "../products/products.queries.ts";

export interface Plan {
  id: string;
  productId: string;
  slug: string;
  name: string;
  labels: Labels;
  kind: string;
  isSystem: boolean;
  sellable: boolean;
  licensingModel: "node_locked" | "floating";
  maxActivations: number;
  documentSeconds: number;
  offlineDocumentSeconds: number | null;
  graceSeconds: number;
  holdsPlaceUntilExpiry: boolean;
  termDefault: "fixed" | "subscription" | "perpetual" | "trial";
  features: string[];
  wildcard: boolean;
  limits: Record<string, number>;
  metadata: Record<string, unknown> | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const PLANS_KEY = ["plans"] as const;

export const plansQuery = (productId: string | null, archived: boolean) =>
  pagedQuery<Plan>(
    [...PLANS_KEY, "list", productId, archived],
    withQuery("/v1/plans", { productId, archived: archived ? "include" : undefined }),
  );

export interface PlanOfflineLife {
  requestedSeconds: number;
  effectiveSeconds: number;
  boundedBy: "setting" | "mdl" | "certificate" | null;
  renewsCertificate: boolean;
  certificateExpiresAt: string | null;
}

export const planOfflineLifeQuery = (id: string) =>
  queryOptions({
    queryKey: [...PLANS_KEY, "offline-life", id],
    queryFn: () => api<PlanOfflineLife>("GET", `/v1/plans/${id}/offline-life`),
  });

export const planQuery = (id: string) =>
  queryOptions({ queryKey: [...PLANS_KEY, "one", id], queryFn: () => api<Plan>("GET", `/v1/plans/${id}`) });
