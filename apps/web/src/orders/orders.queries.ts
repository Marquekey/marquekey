import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export const ORDER_STATUSES = ["pending", "paid", "expired", "failed", "mismatch", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface Order {
  id: string;
  productId: string;
  kind: string;
  status: OrderStatus;
  mismatchReason: string | null;
  isRetryable: boolean;
  customerId: string;
  licenseId: string | null;
  amount: number;
  currency: string;
  paidAt: string | null;
  createdAt: string;
}

export const ORDERS_KEY = ["orders"] as const;

export const ordersQuery = (productId: string | null, status: OrderStatus | "") =>
  pagedQuery<Order>([...ORDERS_KEY, productId, status], withQuery("/v1/orders", { productId, status }));
