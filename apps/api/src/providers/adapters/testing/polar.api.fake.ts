import { randomBytes, randomUUID } from "node:crypto";
import type { ProviderEnvironment } from "@marquekey/db/providers";
import { addDays } from "@marquekey/platform/time";
import { POLAR_API_VERSION, POLAR_APIS, polarSignature, polarSigningKeys } from "../polar.ts";
import {
  type BuyInput,
  type Delivery,
  json,
  outboundOf,
  type ProviderSandbox,
  pageOf,
  type SandboxPurchase,
  type SentRequest,
} from "./sandbox.ts";

export const POLAR_SOURCES = [
  "https://polar.sh/docs/integrate/webhooks/delivery",
  "https://polar.sh/docs/integrate/webhooks/endpoints",
  "https://polar.sh/docs/integrate/webhooks/events",
  "https://polar.sh/docs/integrate/sandbox",
  "https://polar.sh/docs/features/checkout/links",
  "https://polar.sh/docs/api-reference/2026-10/introduction",
  "https://polar.sh/docs/api-reference/2026-10/versioning",
  "https://polar.sh/docs/openapi/2026-10.openapi.json",
  "https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md",
];

const PERIOD_DAYS = 30;
const PARTIAL_REFUND = 100;
const ORGANIZATION_ID = randomUUID();

interface Product {
  id: string;
  name: string;
  price: number;
  isRecurring: boolean;
}

interface Customer {
  id: string;
  email: string;
}

interface Order {
  id: string;
  product: Product;
  customer: Customer;
  subscriptionId: string | null;
  billingReason: string;
  status: string;
  total: number;
  refundedAmount: number;
  seats: number | null;
  metadata: Record<string, string>;
  createdAt: string;
}

interface Subscription {
  id: string;
  product: Product;
  customer: Customer;
  status: string;
  seats: number | null;
  trialEnd: string | null;
  periodStart: string;
  periodEnd: string;
  cancelAtPeriodEnd: boolean;
  endedAt: string | null;
  metadata: Record<string, string>;
  createdAt: string;
}

function customerOf(customer: Customer) {
  return {
    id: customer.id,
    created_at: "2026-01-01T00:00:00.000000Z",
    modified_at: null,
    metadata: {},
    external_id: null,
    email: customer.email,
    email_verified: true,
    type: "individual",
    name: "Ada Buyer",
    billing_name: null,
    billing_address: null,
    tax_id: null,
    locale: null,
    organization_id: ORGANIZATION_ID,
    deleted_at: null,
    avatar_url: null,
  };
}

function productOf(product: Product) {
  return {
    id: product.id,
    created_at: "2026-01-01T00:00:00.000000Z",
    modified_at: null,
    trial_interval: null,
    trial_interval_count: null,
    name: product.name,
    description: null,
    visibility: "public",
    recurring_interval: product.isRecurring ? "month" : null,
    recurring_interval_count: product.isRecurring ? 1 : null,
    is_recurring: product.isRecurring,
    is_archived: false,
    organization_id: ORGANIZATION_ID,
    metadata: {},
    prices: [
      {
        id: `${product.id}-price`,
        amount_type: "fixed",
        price_currency: "usd",
        price_amount: product.price,
        is_archived: false,
        product_id: product.id,
      },
    ],
    benefits: [],
    medias: [],
    attached_custom_fields: [],
  };
}

function subscriptionOf(subscription: Subscription) {
  return {
    created_at: subscription.createdAt,
    modified_at: subscription.createdAt,
    id: subscription.id,
    amount: subscription.product.price,
    currency: "usd",
    recurring_interval: "month",
    recurring_interval_count: 1,
    status: subscription.status,
    current_period_start: subscription.periodStart,
    current_period_end: subscription.periodEnd,
    current_meter_period_start: null,
    current_meter_period_end: null,
    trial_start: subscription.trialEnd === null ? null : subscription.createdAt,
    trial_end: subscription.trialEnd,
    cancel_at_period_end: subscription.cancelAtPeriodEnd,
    canceled_at: subscription.cancelAtPeriodEnd ? subscription.periodStart : null,
    started_at: subscription.createdAt,
    ends_at: subscription.cancelAtPeriodEnd ? subscription.periodEnd : null,
    ended_at: subscription.endedAt,
    pause_at_period_end: false,
    paused_at: null,
    resumes_at: null,
    customer_id: subscription.customer.id,
    product_id: subscription.product.id,
    discount_id: null,
    checkout_id: null,
    seats: subscription.seats,
    units: null,
    customer_cancellation_reason: null,
    customer_cancellation_comment: null,
    metadata: subscription.metadata,
    custom_field_data: {},
    customer: customerOf(subscription.customer),
    product: productOf(subscription.product),
    discount: null,
    prices: productOf(subscription.product).prices,
    meters: [],
    pending_update: null,
  };
}

function orderOf(order: Order, subscription: Subscription | null) {
  const isPaid = order.status !== "pending";
  return {
    id: order.id,
    created_at: order.createdAt,
    modified_at: order.createdAt,
    status: order.status,
    paid: isPaid,
    subtotal_amount: order.total,
    discount_amount: 0,
    net_amount: order.total,
    tax_amount: 0,
    total_amount: order.total,
    applied_balance_amount: 0,
    due_amount: isPaid ? 0 : order.total,
    refunded_amount: order.refundedAmount,
    refunded_tax_amount: 0,
    currency: "usd",
    billing_reason: order.billingReason,
    billing_name: "Ada Buyer",
    billing_address: null,
    invoice_number: `INV-${order.id.slice(0, 8)}`,
    is_invoice_generated: false,
    receipt_number: null,
    seats: order.seats,
    units: null,
    customer_id: order.customer.id,
    product_id: order.product.id,
    discount_id: null,
    subscription_id: order.subscriptionId,
    checkout_id: null,
    metadata: order.metadata,
    custom_field_data: {},
    platform_fee_amount: 0,
    platform_fee_currency: null,
    customer: customerOf(order.customer),
    product: productOf(order.product),
    discount: null,
    subscription: subscription === null ? null : subscriptionOf(subscription),
    items: [
      {
        created_at: order.createdAt,
        modified_at: null,
        id: `${order.id}-item`,
        label: order.product.name,
        amount: order.total,
        tax_amount: 0,
        proration: false,
        product_price_id: `${order.product.id}-price`,
        start_timestamp: subscription?.periodStart ?? null,
        end_timestamp: subscription?.periodEnd ?? null,
      },
    ],
    description: order.product.name,
    refundable_amount: order.total - order.refundedAmount,
    refundable_tax_amount: 0,
  };
}

export class PolarSandbox implements ProviderSandbox {
  readonly kind = "polar";
  readonly sources = POLAR_SOURCES;
  readonly requests: SentRequest[] = [];
  readonly canceledSubscriptions: string[] = [];
  readonly hasTimestamp = true;
  readonly endpoints = new Map<string, { url: string; secret: string; events: string[]; apiVersion: string }>();
  readonly sessions: string[] = [];
  readonly outbound = outboundOf((request) => this.handle(request), this.requests);
  unavailable = false;
  disputesForbidden = false;
  private readonly accounts = new Map<string, ProviderEnvironment>();
  private readonly products = new Map<string, Product>();
  private readonly orders = new Map<string, Order>();
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly disputes: { id: string; status: string; orderId: string }[] = [];
  private readonly hidden = new Set<string>();
  private secret = "";

  get webhookSecret(): string {
    return this.secret;
  }

  private readonly now: () => Date;

  constructor(now: () => Date) {
    this.now = now;
  }

  addAccount(environment: ProviderEnvironment): string {
    const apiKey = `polar_oat_${randomBytes(12).toString("hex")}`;
    this.accounts.set(apiKey, environment);
    return apiKey;
  }

  product(perpetual: boolean): string {
    const id = randomUUID();
    this.products.set(id, {
      id,
      name: perpetual ? "Pro Lifetime" : "Pro Monthly",
      price: perpetual ? 19_900 : 2_900,
      isRecurring: !perpetual,
    });
    return id;
  }

  buy(input: BuyInput): SandboxPurchase {
    const product = this.products.get(input.externalRef);
    if (!product) {
      throw new Error(`no product ${input.externalRef}`);
    }
    const at = this.now();
    const customer = { id: randomUUID(), email: input.email };
    const metadata: Record<string, string> = input.token === undefined ? {} : { reference_id: input.token };
    const seats = input.quantity === undefined ? null : input.quantity;
    if (input.perpetual) {
      const order = this.order(product, customer, null, "purchase", product.price * (seats ?? 1), seats, metadata);
      return this.perpetualHandle(order);
    }
    const isTrial = input.trialDays !== undefined;
    const trialEnd = isTrial ? addDays(at, input.trialDays ?? 0).toISOString() : null;
    const subscription: Subscription = {
      id: randomUUID(),
      product,
      customer,
      status: isTrial ? "trialing" : "active",
      seats,
      trialEnd,
      periodStart: at.toISOString(),
      periodEnd: trialEnd ?? addDays(at, PERIOD_DAYS).toISOString(),
      cancelAtPeriodEnd: false,
      endedAt: null,
      metadata,
      createdAt: at.toISOString(),
    };
    this.subscriptions.set(subscription.id, subscription);
    const total = isTrial ? 0 : product.price * (seats ?? 1);
    const first = this.order(product, customer, subscription.id, "subscription_create", total, seats, metadata);
    return this.subscriptionHandle(subscription, first);
  }

  resign(delivery: Delivery, options: { secret?: string; at?: Date }): Delivery {
    const id = delivery.headers["webhook-id"] ?? "";
    return this.signedAs(id, delivery.type, delivery.body, options.secret, options.at);
  }

  otherEnvironment(): null {
    return null;
  }

  private order(
    product: Product,
    customer: Customer,
    subscriptionId: string | null,
    billingReason: string,
    total: number,
    seats: number | null,
    metadata: Record<string, string>,
  ): Order {
    const order: Order = {
      id: randomUUID(),
      product,
      customer,
      subscriptionId,
      billingReason,
      status: "paid",
      total,
      refundedAmount: 0,
      seats,
      metadata,
      createdAt: this.now().toISOString(),
    };
    this.orders.set(order.id, order);
    return order;
  }

  private signedAs(id: string, type: string, body: string, secret = this.secret, at = this.now()): Delivery {
    const timestamp = String(Math.floor(at.getTime() / 1000));
    const [standard] = polarSigningKeys(secret);
    const signature = standard ? polarSignature(standard, id, timestamp, body) : "";
    return {
      type,
      body,
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": timestamp,
        "webhook-signature": `v1,${signature}`,
        "webhook-api-version": POLAR_API_VERSION,
      },
    };
  }

  private event(type: string, data: unknown): Delivery {
    const body = JSON.stringify({ type, timestamp: this.now().toISOString(), api_version: POLAR_API_VERSION, data });
    return this.signedAs(`msg_${randomBytes(12).toString("hex")}`, type, body);
  }

  private orderEvent(type: string, order: Order) {
    const subscription = order.subscriptionId === null ? null : (this.subscriptions.get(order.subscriptionId) ?? null);
    return this.event(type, orderOf(order, subscription));
  }

  private refund(order: Order, full: boolean) {
    order.refundedAmount = full ? order.total : PARTIAL_REFUND;
    order.status = full ? "refunded" : "partially_refunded";
  }

  private perpetualHandle(order: Order): SandboxPurchase {
    return {
      purchaseRef: order.id,
      subscriptionId: null,
      created: () => [this.orderEvent("order.created", order), this.orderEvent("order.paid", order)],
      renewed: () => [],
      refunded: (full) => {
        this.refund(order, full);
        return [this.orderEvent("order.updated", order), this.orderEvent("order.refunded", order)];
      },
      disputed: () => {
        this.disputes.push({ id: randomUUID(), status: "needs_response", orderId: order.id });
        return [];
      },
      canceled: () => [],
      hide: () => this.hidden.add(order.id),
      show: () => this.hidden.delete(order.id),
    };
  }

  private subscriptionHandle(subscription: Subscription, first: Order): SandboxPurchase {
    let latest = first;
    const subscriptionEvent = (type: string) => this.event(type, subscriptionOf(subscription));
    return {
      purchaseRef: subscription.id,
      subscriptionId: subscription.id,
      created: () => [
        subscriptionEvent("subscription.created"),
        this.orderEvent("order.created", first),
        this.orderEvent("order.paid", first),
        subscriptionEvent("subscription.active"),
      ],
      renewed: () => {
        subscription.status = "active";
        subscription.trialEnd = null;
        subscription.periodStart = subscription.periodEnd;
        subscription.periodEnd = addDays(new Date(subscription.periodEnd), PERIOD_DAYS).toISOString();
        const cycled = [subscriptionEvent("subscription.cycled"), subscriptionEvent("subscription.updated")];
        latest = this.order(
          subscription.product,
          subscription.customer,
          subscription.id,
          "subscription_cycle",
          subscription.product.price * (subscription.seats ?? 1),
          subscription.seats,
          {},
        );
        return [...cycled, this.orderEvent("order.created", latest), this.orderEvent("order.paid", latest)];
      },
      refunded: (full) => {
        this.refund(latest, full);
        return [this.orderEvent("order.updated", latest), this.orderEvent("order.refunded", latest)];
      },
      disputed: () => {
        this.disputes.push({ id: randomUUID(), status: "needs_response", orderId: latest.id });
        return [];
      },
      canceled: () => {
        subscription.cancelAtPeriodEnd = true;
        return [subscriptionEvent("subscription.updated"), subscriptionEvent("subscription.canceled")];
      },
      hide: () => {
        this.hidden.add(subscription.id);
        for (const order of this.orders.values()) {
          if (order.subscriptionId === subscription.id) {
            this.hidden.add(order.id);
          }
        }
      },
      show: () => {
        this.hidden.clear();
      },
    };
  }

  private list(request: SentRequest, rows: unknown[]) {
    const page = Number(request.url.searchParams.get("page") ?? "1");
    const size = Number(request.url.searchParams.get("limit") ?? "10");
    const { slice, lastPage } = pageOf(rows, page, size);
    return json(200, { items: slice, pagination: { total_count: rows.length, max_page: lastPage } });
  }

  private refusal(request: SentRequest): Response | null {
    if (this.unavailable) {
      return json(503, { detail: "unavailable" });
    }
    const environment = request.url.origin === POLAR_APIS.sandbox ? "sandbox" : "production";
    const apiKey = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    if (request.url.origin !== POLAR_APIS[environment] || this.accounts.get(apiKey) !== environment) {
      return json(401, { error: "invalid_token", error_description: "The access token is invalid." });
    }
    if (request.headers.get("polar-version") !== POLAR_API_VERSION) {
      return json(404, { detail: "Not Found" });
    }
    return null;
  }

  private visibleOrders() {
    return [...this.orders.values()].filter((order) => !this.hidden.has(order.id));
  }

  private orderBody(order: Order) {
    const subscription = order.subscriptionId === null ? null : (this.subscriptions.get(order.subscriptionId) ?? null);
    return orderOf(order, subscription);
  }

  private routes(request: SentRequest): Record<string, () => Response> {
    const { searchParams } = request.url;
    return {
      "GET /v1/organizations/": () => this.list(request, [{ id: ORGANIZATION_ID, name: "Acme Inc", slug: "acme" }]),
      "GET /v1/products/": () => this.list(request, [...this.products.values()].map(productOf)),
      "GET /v1/orders/": () => {
        const subscriptionId = searchParams.get("subscription_id");
        const after = searchParams.get("created_after");
        const rows = this.visibleOrders()
          .filter((order) => subscriptionId === null || order.subscriptionId === subscriptionId)
          .filter((order) => after === null || order.createdAt > after)
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
        return this.list(
          request,
          rows.map((order) => this.orderBody(order)),
        );
      },
      "GET /v1/disputes/": () => {
        if (this.disputesForbidden) {
          return json(403, { error: "insufficient_scope" });
        }
        const ids = new Set(searchParams.getAll("order_id"));
        return this.list(
          request,
          this.disputes
            .filter((dispute) => ids.has(dispute.orderId))
            .map((dispute) => ({ id: dispute.id, status: dispute.status, order_id: dispute.orderId, amount: 0 })),
        );
      },
      "POST /v1/webhooks/endpoints": () => {
        const body = request.body as { url: string; events: string[]; api_version: string; format: string };
        const id = randomUUID();
        this.secret = `whsec_${randomBytes(32).toString("base64")}`;
        this.endpoints.set(id, {
          url: body.url,
          secret: this.secret,
          events: body.events,
          apiVersion: body.api_version,
        });
        return json(201, {
          id,
          url: body.url,
          format: body.format,
          secret: this.secret,
          events: body.events,
          api_version: body.api_version,
          organization_id: ORGANIZATION_ID,
          enabled: true,
          uses_standard_webhook_signature: true,
        });
      },
      "POST /v1/customer-sessions/": () => {
        const body = request.body as { customer_id: string };
        this.sessions.push(body.customer_id);
        return json(201, {
          id: randomUUID(),
          token: "polar_cst_fixture",
          customer_id: body.customer_id,
          customer_portal_url: `https://polar.sh/acme/portal?customer_session_token=polar_cst_${body.customer_id}`,
        });
      },
    };
  }

  private byId(request: SentRequest, type: string, id: string): Response {
    if (type === "webhooks/endpoints" && request.method === "DELETE") {
      return this.endpoints.delete(id) ? json(204, null) : json(404, { detail: "Not Found" });
    }
    if (type === "orders" && request.method === "GET") {
      const order = this.visibleOrders().find((row) => row.id === id);
      return order ? json(200, this.orderBody(order)) : json(404, { detail: "Not Found" });
    }
    const subscription = type === "subscriptions" && !this.hidden.has(id) ? this.subscriptions.get(id) : undefined;
    if (!subscription) {
      return json(404, { detail: "Not Found" });
    }
    if (request.method === "PATCH" && (request.body as { cancel_at_period_end?: boolean }).cancel_at_period_end) {
      subscription.cancelAtPeriodEnd = true;
      this.canceledSubscriptions.push(subscription.id);
    }
    return json(200, subscriptionOf(subscription));
  }

  private handle(request: SentRequest): Response {
    const refused = this.refusal(request);
    if (refused) {
      return refused;
    }
    const route = this.routes(request)[`${request.method} ${request.url.pathname}`];
    if (route) {
      return route();
    }
    const pattern = /^\/v1\/(orders|subscriptions|webhooks\/endpoints)\/([0-9a-f-]+)$/;
    const [, type = "", id = ""] = request.url.pathname.match(pattern) ?? [];
    return this.byId(request, type, id);
  }
}
