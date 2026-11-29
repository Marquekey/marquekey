import { useSyncExternalStore } from "react";

const PRODUCT_KEY = "product";

type ProductStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

interface Selection {
  vendorId: string;
  productId: string;
}

function readSelection(storage: ProductStorage | null): Selection | null {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(PRODUCT_KEY) ?? "null");
    if (typeof parsed === "object" && parsed !== null && "vendorId" in parsed && "productId" in parsed) {
      const { vendorId, productId } = parsed;
      return typeof vendorId === "string" && typeof productId === "string" ? { vendorId, productId } : null;
    }
  } catch {}
  return null;
}

export function createProductStore(storage: ProductStorage | null) {
  const listeners = new Set<() => void>();
  let current = readSelection(storage);
  return {
    get: () => current,
    of(vendorId: string): string | null {
      return current?.vendorId === vendorId ? current.productId : null;
    },
    set(vendorId: string, productId: string | null) {
      const next = productId === null ? null : { vendorId, productId };
      if (next?.productId === current?.productId && next?.vendorId === current?.vendorId) {
        return;
      }
      current = next;
      try {
        if (next === null) {
          storage?.removeItem(PRODUCT_KEY);
        } else {
          storage?.setItem(PRODUCT_KEY, JSON.stringify(next));
        }
      } catch {}
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function browserSessionStorage(): ProductStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export const productStore = createProductStore(browserSessionStorage());

export function useSelectedProduct(vendorId: string): [string | null, (productId: string | null) => void] {
  const selection = useSyncExternalStore(productStore.subscribe, productStore.get, productStore.get);
  const productId = selection?.vendorId === vendorId ? selection.productId : null;
  return [productId, (next) => productStore.set(vendorId, next)];
}
