import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export const SALES_CONTACT_STATUSES = ["new", "handled"] as const;
export type SalesContactStatus = (typeof SALES_CONTACT_STATUSES)[number];

export interface SalesContact {
  id: string;
  productId: string;
  name: string;
  email: string;
  company: string | null;
  message: string | null;
  planHint: string | null;
  instance: string | null;
  status: SalesContactStatus;
  anonymizedAt: string | null;
  createdAt: string;
}

export const SALES_CONTACTS_KEY = ["sales-contacts"] as const;

export const salesContactsQuery = (productId: string | null, status: SalesContactStatus | "") =>
  pagedQuery<SalesContact>(
    [...SALES_CONTACTS_KEY, productId, status],
    withQuery("/v1/sales-contacts", { productId, status }),
  );
