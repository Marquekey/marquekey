import type { products } from "@marquekey/db/products";
import type { ApiMessage } from "@marquekey/i18n";
import type { Deps } from "./context.ts";

export type GoLiveProduct = typeof products.$inferSelect;

export interface GoLiveContext {
  vendorId: string;
  product: GoLiveProduct;
}

export interface GoLiveCheck {
  id: string;
  owner: string;
  label: ApiMessage;
  required: (deps: Deps, context: GoLiveContext) => Promise<boolean>;
  done: (deps: Deps, context: GoLiveContext) => Promise<boolean>;
}
