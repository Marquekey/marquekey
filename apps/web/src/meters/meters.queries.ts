import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

type MeterStatus = "active" | "archiving" | "archived";
export type MeterLabels = Partial<Record<"en" | "es" | "pt-BR", string>>;

export interface Meter {
  id: string;
  productId: string;
  key: string;
  labels: MeterLabels;
  unitLabels: MeterLabels;
  billingMode: "true_up";
  includedDefault: number | null;
  unitAmount: number | null;
  minQuantity: number;
  maxQuantity: number | null;
  adjustNextPeriod: boolean;
  billFinalPeriod: boolean;
  holdOnDispute: boolean;
  floorFromLimit: boolean;
  status: MeterStatus;
  plansLimiting: number;
  createdAt: string;
  archivedAt: string | null;
}

export const METERS_KEY = ["meters"] as const;

export const metersQuery = (mode: string, productId: string) =>
  pagedQuery<Meter>(
    [...METERS_KEY, "list", mode, productId],
    withQuery("/v1/meters", { productId, status: "all", limit: 100 }),
  );

export const meterKeysQuery = (mode: string, productId: string) =>
  queryOptions({
    queryKey: [...METERS_KEY, "keys", mode, productId],
    queryFn: () => api<{ keys: string[] }>("GET", withQuery("/v1/meter-keys", { productId })),
    staleTime: 60_000,
  });
