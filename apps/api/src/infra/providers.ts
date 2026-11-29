import type { ProviderEnvironment, ProviderKind, ProviderSubscriptionStatus } from "@marquekey/db/providers";
import type { Interval } from "@marquekey/db/store-settings";
import { lemonSqueezyClient } from "../providers/adapters/lemonsqueezy.ts";
import { paddleClient } from "../providers/adapters/paddle.ts";
import { polarClient } from "../providers/adapters/polar.ts";
import type { OutboundHttp } from "./outbound-http.ts";

export class ProviderApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class ProviderSignatureError extends Error {}

export interface ProviderAccount {
  label: string;
  environment: ProviderEnvironment;
}

export interface ProviderCatalogItem {
  ref: string;
  name: string;
  interval: Interval | null;
  amount: number | null;
  currency: string | null;
}

export interface ProviderWebhook {
  id: string;
  secret: string;
}

export interface ProviderWebhookRequest {
  body: string;
  header: (name: string) => string | undefined;
  secret: string;
  now: Date;
}

export interface ProviderObject {
  kind: string;
  id: string;
}

export interface ProviderWebhookEvent {
  eventId: string;
  type: string;
  environment: ProviderEnvironment | null;
  object: ProviderObject | null;
}

export interface ProviderSubscriptionState {
  id: string;
  customerId: string;
  status: ProviderSubscriptionStatus;
  periodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

export interface ProviderPurchaseTerms {
  externalRef: string;
  quantity: number;
  isPaid: boolean;
  purchasedAt: Date;
  buyer: { email: string; name: string | null };
  amount: number;
  currency: string;
  refundedAmount: number;
  isFullyRefunded: boolean;
  isDisputed: boolean;
  token: string | undefined;
  subscription: ProviderSubscriptionState | null;
}

export interface ProviderClient {
  readonly tokenInWebhookOnly?: boolean;
  verify(request: ProviderWebhookRequest): ProviderWebhookEvent;
  purchaseRef(object: ProviderObject): Promise<string | null>;
  fetchCurrent(object: ProviderObject): Promise<unknown | null>;
  mapToTerms(current: unknown): ProviderPurchaseTerms;
  listRecent(since: Date): Promise<ProviderObject[]>;
  cancelSubscription(subscriptionId: string): Promise<void>;
  readAccount(): Promise<ProviderAccount>;
  listCatalog(): Promise<ProviderCatalogItem[]>;
  createWebhook(url: string): Promise<ProviderWebhook | null>;
  deleteWebhook(id: string): Promise<void>;
  customerPortalUrl(subscription: { customerId: string; subscriptionId: string }): Promise<string | null>;
}

export interface ProviderGateway {
  client(kind: ProviderKind, apiKey: string): ProviderClient;
}

export type ProviderClientFactory = (apiKey: string, outbound: OutboundHttp) => ProviderClient;

export const PROVIDER_CLIENTS: Partial<Record<ProviderKind, ProviderClientFactory>> = {
  paddle: paddleClient,
  lemonsqueezy: lemonSqueezyClient,
  polar: polarClient,
};

const unavailable = () => new ProviderApiError(0, "the adapter of this provider is not available");
const notAvailable = () => Promise.reject(unavailable());
const throwUnavailable = (): never => {
  throw unavailable();
};

export function httpProviders(outbound: OutboundHttp): ProviderGateway {
  return {
    client: (kind, apiKey) =>
      PROVIDER_CLIENTS[kind]?.(apiKey, outbound) ?? {
        verify: throwUnavailable,
        purchaseRef: notAvailable,
        fetchCurrent: notAvailable,
        mapToTerms: throwUnavailable,
        listRecent: notAvailable,
        cancelSubscription: notAvailable,
        readAccount: notAvailable,
        listCatalog: notAvailable,
        createWebhook: notAvailable,
        deleteWebhook: notAvailable,
        customerPortalUrl: notAvailable,
      },
  };
}
