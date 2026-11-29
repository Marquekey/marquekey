import { pagedQuery } from "../infra/paged.ts";
import type { SubscriptionStatus } from "../subscriptions/subscriptions.queries.ts";

export interface StripeConnection {
  id: string;
  mode: string;
  kind: "api_key" | "connect";
  accountId: string;
  livemode: boolean;
  status: "active" | "revoked" | "error" | "disconnected";
  lastError: string | null;
  hasWebhookEndpoint: boolean;
  productIds: string[];
  connectedAt: string;
  disconnectedAt: string | null;
}

export interface LiveSubscription {
  id: string;
  productId: string;
  licenseId: string | null;
  status: SubscriptionStatus;
  currentPeriodEnd: string | null;
}

export interface PaidOrder {
  id: string;
  productId: string;
  licenseId: string | null;
  amount: number;
  currency: string;
}

export type StripeInUse = { kind: "subscriptions"; items: LiveSubscription[] } | { kind: "orders"; items: PaidOrder[] };

export const STRIPE_KEY = ["stripe"] as const;

export const connectionsQuery = (mode: string) =>
  pagedQuery<StripeConnection>([...STRIPE_KEY, "connections", mode], "/v1/stripe/connections");
