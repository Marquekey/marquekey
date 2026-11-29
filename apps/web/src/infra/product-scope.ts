import { useSelectedProduct } from "./product.ts";
import { useCurrentVendor } from "./session.ts";

export function useVendorId(): string {
  return useCurrentVendor()?.id ?? "";
}

export function useProductScope(): string | null {
  const [productId] = useSelectedProduct(useVendorId());
  return productId;
}

export function withQuery(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") {
      query.set(key, String(value));
    }
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

export function productToShow(
  chosen: string,
  scoped: string | null,
  products: readonly { id: string }[] | undefined,
): string {
  if (chosen) {
    return chosen;
  }
  if (scoped && products?.some((product) => product.id === scoped)) {
    return scoped;
  }
  return products?.[0]?.id ?? "";
}
