import { queryOptions } from "@tanstack/react-query";
import { api } from "../../infra/api.ts";
import { pagedQuery } from "../../infra/paged.ts";

export const BRANDS_KEY = ["brands-multiple"] as const;

export interface BrandSummary {
  id: string;
  name: string;
  default: boolean;
}

export interface BrandAssignment {
  locale: string | null;
  brandId: string;
}

export const brandsQuery = (enabled: boolean) => ({
  ...pagedQuery<BrandSummary>([...BRANDS_KEY, "list"], "/v1/brands"),
  enabled,
});

export const assignmentsQuery = (productId: string) =>
  queryOptions({
    queryKey: [...BRANDS_KEY, "assignments", productId],
    queryFn: async () =>
      (await api<{ data: BrandAssignment[] }>("GET", `/v1/products/${productId}/brand-assignments`)).data,
  });
