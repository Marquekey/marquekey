import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export interface StoreCustomer {
  id: string;
  email: string;
  name: string | null;
  createdAt: string;
  deletedAt: string | null;
}

export const STORE_CUSTOMERS_KEY = ["store-customers"] as const;

export const storeCustomersQuery = (email: string) =>
  pagedQuery<StoreCustomer>([...STORE_CUSTOMERS_KEY, email], withQuery("/v1/store-customers", { email }));
