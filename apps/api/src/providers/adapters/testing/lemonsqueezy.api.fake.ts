import type { ProviderEnvironment } from "@marquekey/db/providers";
import { addDays } from "@marquekey/platform/time";
import { LEMON_SQUEEZY_API, lemonSqueezySignature } from "../lemonsqueezy.ts";
import {
  type BuyInput,
  type Delivery,
  iso,
  json,
  nextSerial,
  outboundOf,
  type ProviderSandbox,
  pageOf,
  type SandboxPurchase,
  type SentRequest,
} from "./sandbox.ts";

export const LEMON_SQUEEZY_SOURCES = [
  "https://docs.lemonsqueezy.com/help/webhooks/signing-requests",
  "https://docs.lemonsqueezy.com/help/webhooks/webhook-requests",
  "https://docs.lemonsqueezy.com/help/webhooks/event-types",
  "https://docs.lemonsqueezy.com/help/webhooks/example-payloads",
  "https://docs.lemonsqueezy.com/help/checkout/passing-custom-data",
  "https://docs.lemonsqueezy.com/api/getting-started/requests",
  "https://docs.lemonsqueezy.com/api/orders/the-order-object",
  "https://docs.lemonsqueezy.com/api/order-items/the-order-item-object",
  "https://docs.lemonsqueezy.com/api/subscriptions/the-subscription-object",
  "https://docs.lemonsqueezy.com/api/subscription-invoices/the-subscription-invoice-object",
  "https://docs.lemonsqueezy.com/api/webhooks/create-webhook",
  "https://docs.lemonsqueezy.com/api/users/retrieve-user",
];

const PERIOD_DAYS = 30;
const PARTIAL_REFUND = 100;
const JSON_API = "application/vnd.api+json";

interface Variant {
  id: string;
  productId: string;
  name: string;
  price: number;
  isSubscription: boolean;
}

interface Order {
  id: string;
  storeId: string;
  customerId: string;
  identifier: string;
  orderNumber: number;
  email: string;
  variant: Variant;
  itemId: string;
  quantity: number;
  total: number;
  status: string;
  refunded: boolean;
  refundedAmount: number;
  refundedAt: string | null;
  createdAt: string;
  testMode: boolean;
}

interface Subscription {
  id: string;
  order: Order;
  status: string;
  cancelled: boolean;
  trialEndsAt: string | null;
  renewsAt: string;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Invoice {
  id: string;
  subscription: Subscription;
  billingReason: string;
  status: string;
  total: number;
  refunded: boolean;
  refundedAmount: number;
  createdAt: string;
}

function links(type: string, id: string, related: string[]) {
  return {
    relationships: Object.fromEntries(
      related.map((name) => [
        name,
        {
          links: {
            related: `${LEMON_SQUEEZY_API}/v1/${type}/${id}/${name}`,
            self: `${LEMON_SQUEEZY_API}/v1/${type}/${id}/relationships/${name}`,
          },
        },
      ]),
    ),
    links: { self: `${LEMON_SQUEEZY_API}/v1/${type}/${id}` },
  };
}

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function orderResource(order: Order) {
  return {
    type: "orders",
    id: order.id,
    attributes: {
      store_id: Number(order.storeId),
      customer_id: Number(order.customerId),
      identifier: order.identifier,
      order_number: order.orderNumber,
      user_name: "Ada Buyer",
      user_email: order.email,
      currency: "USD",
      currency_rate: "1.0000",
      subtotal: order.total,
      setup_fee: 0,
      discount_total: 0,
      tax: 0,
      total: order.total,
      refunded_amount: order.refundedAmount,
      subtotal_usd: order.total,
      setup_fee_usd: 0,
      discount_total_usd: 0,
      tax_usd: 0,
      total_usd: order.total,
      refunded_amount_usd: order.refundedAmount,
      tax_name: null,
      tax_rate: "0.00",
      tax_inclusive: false,
      status: order.status,
      status_formatted: order.status === "paid" ? "Paid" : "Refunded",
      refunded: order.refunded,
      refunded_at: order.refundedAt,
      subtotal_formatted: money(order.total),
      setup_fee_formatted: money(0),
      discount_total_formatted: money(0),
      tax_formatted: money(0),
      total_formatted: money(order.total),
      refunded_amount_formatted: money(order.refundedAmount),
      first_order_item: {
        id: Number(order.itemId),
        order_id: Number(order.id),
        product_id: Number(order.variant.productId),
        variant_id: Number(order.variant.id),
        product_name: "Pro",
        variant_name: order.variant.name,
        price: order.variant.price,
        created_at: order.createdAt,
        updated_at: order.createdAt,
        test_mode: order.testMode,
      },
      urls: { receipt: `https://app.lemonsqueezy.com/my-orders/${order.identifier}?signature=fixture` },
      created_at: order.createdAt,
      updated_at: order.createdAt,
      test_mode: order.testMode,
    },
    ...links("orders", order.id, [
      "store",
      "customer",
      "order-items",
      "subscriptions",
      "license-keys",
      "discount-redemptions",
    ]),
  };
}

function itemResource(order: Order) {
  return {
    type: "order-items",
    id: order.itemId,
    attributes: {
      order_id: Number(order.id),
      product_id: Number(order.variant.productId),
      variant_id: Number(order.variant.id),
      product_name: "Pro",
      variant_name: order.variant.name,
      price: order.variant.price,
      quantity: order.quantity,
      created_at: order.createdAt,
      updated_at: order.createdAt,
    },
    ...links("order-items", order.itemId, ["order", "product", "variant"]),
  };
}

function subscriptionResource(subscription: Subscription) {
  const { order } = subscription;
  const portal = `https://my-store.lemonsqueezy.com/billing?expires=1&signature=${subscription.id}`;
  return {
    type: "subscriptions",
    id: subscription.id,
    attributes: {
      store_id: Number(order.storeId),
      customer_id: Number(order.customerId),
      order_id: Number(order.id),
      order_item_id: Number(order.itemId),
      product_id: Number(order.variant.productId),
      variant_id: Number(order.variant.id),
      product_name: "Pro",
      variant_name: order.variant.name,
      user_name: "Ada Buyer",
      user_email: order.email,
      status: subscription.status,
      status_formatted: subscription.status,
      card_brand: "visa",
      card_last_four: "4242",
      payment_processor: "stripe",
      pause: null,
      cancelled: subscription.cancelled,
      trial_ends_at: subscription.trialEndsAt,
      billing_anchor: 12,
      first_subscription_item:
        subscription.status === "on_trial"
          ? null
          : {
              id: Number(subscription.id),
              subscription_id: Number(subscription.id),
              price_id: 1,
              quantity: order.quantity,
              created_at: subscription.createdAt,
              updated_at: subscription.updatedAt,
            },
      urls: {
        update_payment_method: `${portal}&payment`,
        customer_portal: portal,
        customer_portal_update_subscription: `${portal}&update`,
      },
      renews_at: subscription.renewsAt,
      ends_at: subscription.endsAt,
      created_at: subscription.createdAt,
      updated_at: subscription.updatedAt,
      test_mode: order.testMode,
    },
    ...links("subscriptions", subscription.id, [
      "store",
      "customer",
      "order",
      "order-item",
      "product",
      "variant",
      "subscription-items",
      "subscription-invoices",
    ]),
  };
}

function invoiceResource(invoice: Invoice) {
  const { order } = invoice.subscription;
  return {
    type: "subscription-invoices",
    id: invoice.id,
    attributes: {
      store_id: Number(order.storeId),
      subscription_id: Number(invoice.subscription.id),
      customer_id: Number(order.customerId),
      user_name: "Ada Buyer",
      user_email: order.email,
      billing_reason: invoice.billingReason,
      card_brand: "visa",
      card_last_four: "4242",
      currency: "USD",
      currency_rate: "1.00000000",
      status: invoice.status,
      status_formatted: invoice.status,
      refunded: invoice.refunded,
      refunded_at: invoice.refunded ? invoice.createdAt : null,
      subtotal: invoice.total,
      discount_total: 0,
      tax: 0,
      tax_inclusive: false,
      total: invoice.total,
      refunded_amount: invoice.refundedAmount,
      subtotal_usd: invoice.total,
      discount_total_usd: 0,
      tax_usd: 0,
      total_usd: invoice.total,
      refunded_amount_usd: invoice.refundedAmount,
      subtotal_formatted: money(invoice.total),
      discount_total_formatted: money(0),
      tax_formatted: money(0),
      total_formatted: money(invoice.total),
      refunded_amount_formatted: money(invoice.refundedAmount),
      urls: {
        invoice_url: `https://app.lemonsqueezy.com/my-orders/${order.identifier}/subscription-invoice/${invoice.id}`,
      },
      created_at: invoice.createdAt,
      updated_at: invoice.createdAt,
      test_mode: order.testMode,
    },
    ...links("subscription-invoices", invoice.id, ["store", "subscription", "customer"]),
  };
}

export class LemonSqueezySandbox implements ProviderSandbox {
  readonly kind = "lemonsqueezy";
  readonly sources = LEMON_SQUEEZY_SOURCES;
  readonly requests: SentRequest[] = [];
  readonly canceledSubscriptions: string[] = [];
  readonly hasTimestamp = false;
  readonly webhooks = new Map<string, { url: string; secret: string; events: string[]; testMode: boolean }>();
  readonly outbound = outboundOf((request) => this.handle(request), this.requests);
  unavailable = false;
  private readonly accounts = new Map<string, boolean>();
  private readonly storeId = String(nextSerial());
  private readonly variants = new Map<string, Variant>();
  private readonly orders = new Map<string, Order>();
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly invoices = new Map<string, Invoice>();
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
    const apiKey = `ls_fixture_${nextSerial()}`;
    this.accounts.set(apiKey, environment === "sandbox");
    return apiKey;
  }

  product(perpetual: boolean): string {
    const id = String(nextSerial());
    this.variants.set(id, {
      id,
      productId: String(nextSerial()),
      name: perpetual ? "Lifetime" : "Monthly",
      price: perpetual ? 19_900 : 2_900,
      isSubscription: !perpetual,
    });
    return id;
  }

  buy(input: BuyInput): SandboxPurchase {
    const variant = this.variants.get(input.externalRef);
    if (!variant) {
      throw new Error(`no variant ${input.externalRef}`);
    }
    const at = this.now();
    const quantity = input.quantity ?? 1;
    const isTrial = input.trialDays !== undefined;
    const testMode = [...this.webhooks.values()].at(-1)?.testMode ?? true;
    const order: Order = {
      id: String(nextSerial()),
      storeId: this.storeId,
      customerId: String(nextSerial()),
      identifier: crypto.randomUUID(),
      orderNumber: nextSerial(),
      email: input.email,
      variant,
      itemId: String(nextSerial()),
      quantity,
      total: isTrial ? 0 : variant.price * quantity,
      status: "paid",
      refunded: false,
      refundedAmount: 0,
      refundedAt: null,
      createdAt: iso(at),
      testMode,
    };
    this.orders.set(order.id, order);
    const custom = input.token === undefined ? undefined : { mk: input.token };
    if (input.perpetual) {
      return this.perpetualHandle(order, custom);
    }
    const trialEnd = isTrial ? addDays(at, input.trialDays ?? 0) : null;
    const subscription: Subscription = {
      id: String(nextSerial()),
      order,
      status: isTrial ? "on_trial" : "active",
      cancelled: false,
      trialEndsAt: trialEnd === null ? null : iso(trialEnd),
      renewsAt: iso(trialEnd ?? addDays(at, PERIOD_DAYS)),
      endsAt: null,
      createdAt: iso(at),
      updatedAt: iso(at),
    };
    this.subscriptions.set(subscription.id, subscription);
    const initial = isTrial ? null : this.invoice(subscription, "initial", order.total);
    return this.subscriptionHandle(subscription, initial, custom);
  }

  resign(delivery: Delivery, options: { secret?: string }): Delivery {
    return this.signed(delivery.type, JSON.parse(delivery.body), options.secret);
  }

  otherEnvironment(delivery: Delivery): Delivery {
    const body = JSON.parse(delivery.body) as { data: { attributes: { test_mode: boolean } } };
    body.data.attributes.test_mode = !body.data.attributes.test_mode;
    return this.signed(delivery.type, body);
  }

  private invoice(subscription: Subscription, billingReason: string, total: number): Invoice {
    const invoice: Invoice = {
      id: String(nextSerial()),
      subscription,
      billingReason,
      status: "paid",
      total,
      refunded: false,
      refundedAmount: 0,
      createdAt: iso(this.now()),
    };
    this.invoices.set(invoice.id, invoice);
    return invoice;
  }

  private signed(type: string, body: unknown, secret = this.secret): Delivery {
    const text = JSON.stringify(body);
    return {
      type,
      body: text,
      headers: {
        "content-type": "application/json",
        "x-event-name": type,
        "x-signature": lemonSqueezySignature(secret, text),
      },
    };
  }

  private event(type: string, data: unknown, custom?: Record<string, string>): Delivery {
    return this.signed(type, { meta: { event_name: type, ...(custom ? { custom_data: custom } : {}) }, data });
  }

  private refundOrder(order: Order, full: boolean) {
    order.refundedAmount = full ? order.total : PARTIAL_REFUND;
    order.refunded = full;
    order.status = full ? "refunded" : "partial_refund";
    order.refundedAt = full ? iso(this.now()) : null;
  }

  private perpetualHandle(order: Order, custom: Record<string, string> | undefined): SandboxPurchase {
    return {
      purchaseRef: order.id,
      subscriptionId: null,
      created: () => [this.event("order_created", orderResource(order), custom)],
      renewed: () => [],
      refunded: (full) => {
        this.refundOrder(order, full);
        return [this.event("order_refunded", orderResource(order), custom)];
      },
      disputed: () => null,
      canceled: () => [],
      hide: () => this.hidden.add(order.id),
      show: () => this.hidden.delete(order.id),
    };
  }

  private subscriptionHandle(
    subscription: Subscription,
    initial: Invoice | null,
    custom: Record<string, string> | undefined,
  ): SandboxPurchase {
    const { order } = subscription;
    const touch = () => {
      subscription.updatedAt = iso(this.now());
    };
    let latest = initial;
    return {
      purchaseRef: order.id,
      subscriptionId: subscription.id,
      created: () => [
        this.event("order_created", orderResource(order), custom),
        this.event("subscription_created", subscriptionResource(subscription), custom),
        ...(initial ? [this.event("subscription_payment_success", invoiceResource(initial))] : []),
      ],
      renewed: () => {
        subscription.status = "active";
        subscription.trialEndsAt = null;
        subscription.renewsAt = iso(addDays(new Date(subscription.renewsAt), PERIOD_DAYS));
        touch();
        latest = this.invoice(subscription, "renewal", order.variant.price * order.quantity);
        return [
          this.event("subscription_payment_success", invoiceResource(latest)),
          this.event("subscription_updated", subscriptionResource(subscription), custom),
        ];
      },
      refunded: (full) => {
        if (latest === null) {
          return [];
        }
        latest.refundedAmount = full ? latest.total : PARTIAL_REFUND;
        latest.refunded = full;
        latest.status = full ? "refunded" : "partial_refund";
        const deliveries = [this.event("subscription_payment_refunded", invoiceResource(latest))];
        if (latest.billingReason === "initial") {
          this.refundOrder(order, full);
          deliveries.unshift(this.event("order_refunded", orderResource(order), custom));
        }
        return deliveries;
      },
      disputed: () => null,
      canceled: () => {
        subscription.status = "cancelled";
        subscription.cancelled = true;
        subscription.endsAt = subscription.renewsAt;
        touch();
        return [
          this.event("subscription_cancelled", subscriptionResource(subscription), custom),
          this.event("subscription_updated", subscriptionResource(subscription), custom),
        ];
      },
      hide: () => {
        this.hidden.add(order.id);
        this.hidden.add(subscription.id);
      },
      show: () => {
        this.hidden.delete(order.id);
        this.hidden.delete(subscription.id);
      },
    };
  }

  private list(request: SentRequest, rows: unknown[]) {
    const page = Number(request.url.searchParams.get("page[number]") ?? "1");
    const size = Number(request.url.searchParams.get("page[size]") ?? "10");
    const { slice, lastPage } = pageOf(rows, page, size);
    return json(200, {
      meta: { page: { currentPage: page, from: 1, lastPage, perPage: size, to: slice.length, total: rows.length } },
      jsonapi: { version: "1.0" },
      data: slice,
    });
  }

  private visibleOrders() {
    return [...this.orders.values()].filter((order) => !this.hidden.has(order.id));
  }

  private visibleSubscriptions() {
    return [...this.subscriptions.values()].filter((subscription) => !this.hidden.has(subscription.id));
  }

  private newestFirst<T extends { createdAt: string }>(rows: T[]): T[] {
    return [...rows].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  private one(row: unknown) {
    return row === undefined
      ? json(404, { errors: [{ status: "404", title: "Not Found" }] })
      : json(200, { data: row });
  }

  private refusal(request: SentRequest): Response | null {
    if (this.unavailable) {
      return json(503, { errors: [{ status: "503" }] });
    }
    if (request.url.origin !== LEMON_SQUEEZY_API || request.headers.get("accept") !== JSON_API) {
      return json(406, { errors: [{ status: "406" }] });
    }
    const apiKey = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    if (!this.accounts.has(apiKey)) {
      return json(401, { errors: [{ status: "401", title: "Unauthenticated" }] });
    }
    return null;
  }

  private routes(request: SentRequest, isTest: boolean): Record<string, () => Response> {
    const filter = (key: string) => request.url.searchParams.get(`filter[${key}]`);
    return {
      "GET /v1/users/me": () =>
        json(200, {
          meta: { test_mode: isTest },
          data: { type: "users", id: "1", attributes: { name: "Ada Owner", email: "owner@example.com" } },
        }),
      "GET /v1/stores": () =>
        this.list(request, [{ type: "stores", id: this.storeId, attributes: { name: "Acme Store" } }]),
      "GET /v1/variants": () =>
        this.list(
          request,
          [...this.variants.values()].map((variant) => ({
            type: "variants",
            id: variant.id,
            attributes: {
              product_id: Number(variant.productId),
              name: variant.name,
              price: variant.price,
              is_subscription: variant.isSubscription,
              interval: variant.isSubscription ? "month" : null,
              interval_count: variant.isSubscription ? 1 : null,
              status: "published",
            },
          })),
        ),
      "GET /v1/products": () =>
        this.list(
          request,
          [...new Set([...this.variants.values()].map((variant) => variant.productId))].map((id) => ({
            type: "products",
            id,
            attributes: { name: "Pro" },
          })),
        ),
      "GET /v1/orders": () => this.list(request, this.newestFirst(this.visibleOrders()).map(orderResource)),
      "GET /v1/order-items": () =>
        this.list(
          request,
          this.visibleOrders()
            .filter((order) => order.id === filter("order_id"))
            .map(itemResource),
        ),
      "GET /v1/subscriptions": () =>
        this.list(
          request,
          this.newestFirst(
            this.visibleSubscriptions().filter((row) => !filter("order_id") || row.order.id === filter("order_id")),
          ).map(subscriptionResource),
        ),
      "GET /v1/subscription-invoices": () =>
        this.list(
          request,
          this.newestFirst(
            [...this.invoices.values()].filter(
              (row) =>
                !this.hidden.has(row.subscription.id) &&
                (!filter("subscription_id") || row.subscription.id === filter("subscription_id")),
            ),
          ).map(invoiceResource),
        ),
      "POST /v1/webhooks": () => {
        const body = request.body as {
          data: { attributes: { url: string; secret: string; events: string[]; test_mode?: boolean } };
        };
        const id = String(nextSerial());
        const { url, secret, events } = body.data.attributes;
        this.webhooks.set(id, { url, secret, events, testMode: body.data.attributes.test_mode === true });
        this.secret = secret;
        return json(201, { data: { type: "webhooks", id, attributes: { url, events, test_mode: isTest } } });
      },
    };
  }

  private byId(request: SentRequest, type: string, id: string): Response {
    if (type === "webhooks" && request.method === "DELETE") {
      return this.webhooks.delete(id) ? json(204, null) : json(404, { errors: [] });
    }
    if (type === "orders" && request.method === "GET") {
      const order = this.visibleOrders().find((row) => row.id === id);
      return this.one(order ? orderResource(order) : undefined);
    }
    const subscription =
      type === "subscriptions" ? this.visibleSubscriptions().find((row) => row.id === id) : undefined;
    if (subscription && request.method === "DELETE") {
      subscription.status = "cancelled";
      subscription.cancelled = true;
      subscription.endsAt = subscription.renewsAt;
      this.canceledSubscriptions.push(subscription.id);
    }
    return this.one(subscription ? subscriptionResource(subscription) : undefined);
  }

  private handle(request: SentRequest): Response {
    const refused = this.refusal(request);
    if (refused) {
      return refused;
    }
    const apiKey = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    const route = this.routes(request, this.accounts.get(apiKey) === true)[`${request.method} ${request.url.pathname}`];
    if (route) {
      return route();
    }
    const [, type = "", id = ""] = request.url.pathname.match(/^\/v1\/([a-z-]+)\/(\d+)$/) ?? [];
    return this.byId(request, type, id);
  }
}
