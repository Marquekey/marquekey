import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export interface Customer {
  id: string;
  name: string;
  resellerId: string | null;
  externalRef: string | null;
  notes: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Contact {
  id: string;
  customerId: string;
  email: string;
  name: string | null;
  locale: string;
  portalRole: "viewer" | "manager";
  createdAt: string;
}

export interface CustomerDetail extends Customer {
  contacts: Contact[];
}

export const CUSTOMERS_KEY = ["customers"] as const;

export const customersQuery = (q: string, archived: boolean) =>
  pagedQuery<Customer>(
    [...CUSTOMERS_KEY, "list", q, archived],
    withQuery("/v1/customers", { q, archived: archived ? "include" : undefined }),
  );

export const activeCustomersQuery = (q: string) => customersQuery(q, false);

export const customerQuery = (id: string) =>
  queryOptions({
    queryKey: [...CUSTOMERS_KEY, "one", id],
    queryFn: () => api<CustomerDetail>("GET", `/v1/customers/${id}`),
  });
