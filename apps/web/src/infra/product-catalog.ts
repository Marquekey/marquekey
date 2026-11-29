import { queryOptions, useQuery } from "@tanstack/react-query";
import { type Feature, featuresQuery, type Limit, limitsQuery } from "../products/products.queries.ts";
import { api } from "./api.ts";
import { useSubject } from "./can.ts";
import { useAllItems } from "./paged.ts";
import { productsQuery } from "./product.queries.ts";
import { useVendorId } from "./product-scope.ts";

export interface ResellerCatalog {
  product: { id: string; name: string; slug: string };
  features: Feature[];
  limits: (Limit & { max: number | null })[];
  maxActivations: number | null;
}

export const resellerCatalogQuery = queryOptions({
  queryKey: ["reseller-catalog"],
  queryFn: () => api<ResellerCatalog>("GET", "/v1/reseller-catalog"),
});

export function useProductCatalog(productId: string, enabled = true) {
  const { isReseller } = useSubject();
  const fromVendor = enabled && productId !== "" && !isReseller;
  const resale = useQuery({ ...resellerCatalogQuery, enabled: enabled && isReseller });
  const features = useAllItems({ ...featuresQuery(productId), enabled: fromVendor });
  const limits = useAllItems({ ...limitsQuery(productId), enabled: fromVendor });
  if (isReseller) {
    return {
      resale: resale.data ?? null,
      features: (resale.data?.features ?? []) as Feature[],
      limits: { items: (resale.data?.limits ?? []) as Limit[], complete: resale.isSuccess, isError: resale.isError },
    };
  }
  return { resale: null, features: features.items, limits };
}

export function useProductNames(): (productId: string) => string {
  const { isReseller } = useSubject();
  const products = useQuery({ ...productsQuery(useVendorId()), enabled: !isReseller });
  const resale = useQuery({ ...resellerCatalogQuery, enabled: isReseller });
  const resold = resale.data ? [resale.data.product] : [];
  const named = isReseller ? resold : (products.data ?? []);
  return (productId) => named.find((product) => product.id === productId)?.name ?? productId;
}
