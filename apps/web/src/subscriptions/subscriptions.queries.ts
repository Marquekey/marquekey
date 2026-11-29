import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export const SUBSCRIPTION_STATUSES = [
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
  "paused",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface Subscription {
  id: string;
  productId: string;
  licenseId: string | null;
  kind: "license" | "support" | "reseller";
  status: SubscriptionStatus;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  lastPaymentError: string | null;
  lastPaymentFailedAt: string | null;
  syncedAt: string | null;
  isSynced: boolean;
  createdAt: string;
}

export const SUBSCRIPTIONS_KEY = ["subscriptions"] as const;

export const subscriptionsQuery = (productId: string | null, status: SubscriptionStatus | "") =>
  pagedQuery<Subscription>(
    [...SUBSCRIPTIONS_KEY, productId, status],
    withQuery("/v1/subscriptions", { productId, status }),
  );
