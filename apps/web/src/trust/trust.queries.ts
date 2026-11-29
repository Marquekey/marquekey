import type { QueryClient } from "@tanstack/react-query";
import { PRODUCTS_KEY } from "../products/products.queries.ts";

export function refreshTrust(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: PRODUCTS_KEY });
}

export function modePath(productId: string, mode: string) {
  return `/v1/products/${productId}/modes/${mode}`;
}
