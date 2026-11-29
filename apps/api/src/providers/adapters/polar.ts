import { createHmac } from "node:crypto";
import type { ProviderEnvironment, ProviderSubscriptionStatus } from "@marquekey/db/providers";
import type { Interval } from "@marquekey/db/store-settings";
import { z } from "zod";
import { timingSafeEqual } from "../../infra/encoding.ts";
import type { OutboundHttp } from "../../infra/outbound-http.ts";
import {
  ProviderApiError,
  type ProviderClient,
  type ProviderObject,
  type ProviderPurchaseTerms,
  ProviderSignatureError,
} from "../../infra/providers.ts";
import { type ApiRequest, call, callOrNull, dateOf, discard, send } from "./http.ts";

export const POLAR_API_VERSION = "2026-10";
export const POLAR_APIS: Record<ProviderEnvironment, string> = {
  production: "https://api.polar.sh",
  sandbox: "https://sandbox-api.polar.sh",
};
export const POLAR_TOKEN_KEYS = ["mk", "reference_id"] as const;
const SECRET_PREFIX = "whsec_";
const SIGNATURE_VERSION = "v1,";
const TOLERANCE_SECONDS = 300;
const PAGE_SIZE = "100";
const LABEL_MAX = 120;
const PROBE_ORDER: ProviderEnvironment[] = ["production", "sandbox"];

const ORDER_EVENTS = new Set(["order.paid", "order.updated", "order.refunded"]);
const SUBSCRIPTION_EVENTS = new Set([
  "subscription.created",
  "subscription.updated",
  "subscription.active",
  "subscription.canceled",
  "subscription.uncanceled",
  "subscription.revoked",
  "subscription.past_due",
]);
export const POLAR_EVENTS = [...ORDER_EVENTS, ...SUBSCRIPTION_EVENTS];

const PAID_ORDER_STATUSES = new Set(["paid", "refunded", "partially_refunded"]);
const OPEN_DISPUTES = new Set(["needs_response", "under_review", "lost"]);
const SUBSCRIPTION_STATUSES: Record<string, ProviderSubscriptionStatus> = {
  trialing: "trialing",
  active: "active",
  past_due: "past_due",
  unpaid: "past_due",
  incomplete: "past_due",
  paused: "paused",
  canceled: "canceled",
  incomplete_expired: "canceled",
};
const INTERVALS: Record<string, Interval> = { "month:1": "P1M", "month:3": "P3M", "month:6": "P6M", "year:1": "P1Y" };

const Moment = z.string().nullable().optional();
const Count = z.number().int().positive().nullable().optional();
const Metadata = z.record(z.string(), z.unknown()).nullable().optional();
const Customer = z.object({
  id: z.string(),
  email: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
});

const Order = z.object({
  id: z.string(),
  created_at: z.string(),
  status: z.string(),
  paid: z.boolean(),
  total_amount: z.number(),
  refunded_amount: z.number(),
  refunded_tax_amount: z.number().nullable().optional(),
  currency: z.string(),
  product_id: z.string().nullable().optional(),
  subscription_id: z.string().nullable().optional(),
  seats: Count,
  units: Count,
  metadata: Metadata,
  customer: Customer,
});
type OrderRow = z.infer<typeof Order>;

const Subscription = z.object({
  id: z.string(),
  created_at: z.string(),
  status: z.string(),
  currency: z.string(),
  current_period_end: Moment,
  trial_end: Moment,
  ends_at: Moment,
  ended_at: Moment,
  cancel_at_period_end: z.boolean(),
  customer_id: z.string(),
  product_id: z.string(),
  seats: Count,
  units: Count,
  metadata: Metadata,
  customer: Customer,
});
type SubscriptionRow = z.infer<typeof Subscription>;

const Dispute = z.object({ id: z.string(), status: z.string(), order_id: z.string() });

const Product = z.object({
  id: z.string(),
  name: z.string(),
  recurring_interval: z.string().nullable().optional(),
  recurring_interval_count: z.number().nullable().optional(),
  prices: z
    .array(
      z.object({
        amount_type: z.string(),
        price_amount: z.number().optional(),
        price_currency: z.string().optional(),
      }),
    )
    .default([]),
});

const Envelope = z.object({ type: z.string(), data: z.record(z.string(), z.unknown()) });

interface PolarPurchase {
  subscription: SubscriptionRow | null;
  orders: OrderRow[];
  disputes: z.infer<typeof Dispute>[];
}

export function polarSignature(key: Buffer, id: string, timestamp: string, body: string): string {
  return createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
}

export function polarSigningKeys(secret: string): Buffer[] {
  const encoded = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  return [Buffer.from(encoded, "base64"), Buffer.from(secret, "utf8")];
}

function parsedBody(body: string): z.infer<typeof Envelope> {
  try {
    return Envelope.parse(JSON.parse(body));
  } catch {
    throw new ProviderSignatureError("the body is not a Polar event");
  }
}

function objectOf(event: z.infer<typeof Envelope>): ProviderObject | null {
  const data = z.object({ id: z.string(), subscription_id: z.string().nullable().optional() }).safeParse(event.data);
  if (!data.success) {
    return null;
  }
  if (ORDER_EVENTS.has(event.type)) {
    const subscriptionId = data.data.subscription_id;
    return subscriptionId ? { kind: "subscription", id: subscriptionId } : { kind: "order", id: data.data.id };
  }
  return SUBSCRIPTION_EVENTS.has(event.type) ? { kind: "subscription", id: data.data.id } : null;
}

function byCreation<T extends { created_at: string }>(rows: T[]): T[] {
  return [...rows].sort((left, right) => left.created_at.localeCompare(right.created_at));
}

function tokenOf(...sources: (Record<string, unknown> | null | undefined)[]): string | undefined {
  for (const source of sources) {
    for (const key of POLAR_TOKEN_KEYS) {
      const value = source?.[key];
      if (typeof value === "string" && value !== "") {
        return value;
      }
    }
  }
  return undefined;
}

function periodEndOf(subscription: SubscriptionRow): Date | null {
  if (subscription.status === "trialing") {
    return dateOf(subscription.trial_end) ?? dateOf(subscription.current_period_end);
  }
  if (subscription.status === "canceled") {
    return dateOf(subscription.ended_at) ?? dateOf(subscription.ends_at) ?? dateOf(subscription.current_period_end);
  }
  return dateOf(subscription.current_period_end);
}

function termsOf(purchase: PolarPurchase): ProviderPurchaseTerms {
  const { subscription } = purchase;
  const orders = byCreation(purchase.orders);
  const first = orders[0] ?? null;
  const paid = orders.filter((order) => order.paid || PAID_ORDER_STATUSES.has(order.status));
  const latest = paid.at(-1) ?? null;
  const customer = subscription?.customer ?? first?.customer ?? null;
  const isPaid = paid.length > 0 || subscription?.status === "trialing";
  return {
    externalRef: subscription?.product_id ?? first?.product_id ?? "",
    quantity: subscription?.seats ?? subscription?.units ?? first?.seats ?? first?.units ?? 1,
    isPaid,
    purchasedAt: dateOf(subscription?.created_at ?? first?.created_at) ?? new Date(0),
    buyer: { email: customer?.email ?? "", name: customer?.name ?? null },
    amount: Math.round(latest?.total_amount ?? 0),
    currency: latest?.currency ?? subscription?.currency ?? first?.currency ?? "usd",
    refundedAmount: Math.round(
      orders.reduce((sum, order) => sum + order.refunded_amount + (order.refunded_tax_amount ?? 0), 0),
    ),
    isFullyRefunded: paid.length > 0 && paid.every((order) => order.status === "refunded"),
    isDisputed: purchase.disputes.some((dispute) => OPEN_DISPUTES.has(dispute.status)),
    token: tokenOf(subscription?.metadata, first?.metadata),
    subscription:
      subscription === null
        ? null
        : {
            id: subscription.id,
            customerId: subscription.customer_id,
            status: SUBSCRIPTION_STATUSES[subscription.status] ?? "past_due",
            periodEnd: periodEndOf(subscription),
            cancelAtPeriodEnd: subscription.cancel_at_period_end,
          },
  };
}

export function polarClient(apiKey: string, outbound: OutboundHttp): ProviderClient {
  const requestAt = (base: string, method: ApiRequest["method"], path: string, body?: unknown): ApiRequest => ({
    method,
    url: `${base}${path}`,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${apiKey}`,
      "polar-version": POLAR_API_VERSION,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body,
  });

  const probe = async (): Promise<ProviderEnvironment> => {
    for (const environment of PROBE_ORDER) {
      const { status } = await send(outbound, requestAt(POLAR_APIS[environment], "GET", "/v1/organizations/?limit=1"));
      if (status < 400) {
        return environment;
      }
      if (status !== 401) {
        throw new ProviderApiError(status, `the provider answered ${status}`);
      }
    }
    throw new ProviderApiError(401, "the provider rejected the token");
  };

  let found: Promise<ProviderEnvironment> | null = null;
  const environmentOf = () => {
    found ??= probe().catch((error: unknown) => {
      found = null;
      throw error;
    });
    return found;
  };

  const request = async (method: ApiRequest["method"], path: string, body?: unknown) =>
    requestAt(POLAR_APIS[await environmentOf()], method, path, body);

  const listAll = async <T extends z.ZodType>(path: string, filter: [string, string][], item: T) => {
    const rows: z.infer<T>[] = [];
    const Page = z.object({ items: z.array(item), pagination: z.object({ max_page: z.number() }) });
    for (let page = 1; ; page += 1) {
      const query = new URLSearchParams([...filter, ["page", String(page)], ["limit", PAGE_SIZE]]);
      const answer = await call(outbound, Page, await request("GET", `${path}?${query}`));
      rows.push(...answer.items);
      if (page >= answer.pagination.max_page || answer.items.length === 0) {
        return rows;
      }
    }
  };

  const disputesOf = async (orders: OrderRow[]) => {
    if (orders.length === 0) {
      return [];
    }
    try {
      return await listAll(
        "/v1/disputes/",
        orders.map((order): [string, string] => ["order_id", order.id]),
        Dispute,
      );
    } catch (error) {
      if (error instanceof ProviderApiError && error.status === 403) {
        return [];
      }
      throw error;
    }
  };

  const currentOf = async (object: ProviderObject): Promise<PolarPurchase | null> => {
    const id = encodeURIComponent(object.id);
    if (object.kind === "order") {
      const order = await callOrNull(outbound, Order, await request("GET", `/v1/orders/${id}`));
      return order === null ? null : { subscription: null, orders: [order], disputes: await disputesOf([order]) };
    }
    const subscription = await callOrNull(outbound, Subscription, await request("GET", `/v1/subscriptions/${id}`));
    if (subscription === null) {
      return null;
    }
    const orders = await listAll("/v1/orders/", [["subscription_id", subscription.id]], Order);
    return { subscription, orders, disputes: await disputesOf(orders) };
  };

  return {
    verify: (incoming) => {
      const id = incoming.header("webhook-id") ?? "";
      const timestamp = incoming.header("webhook-timestamp") ?? "";
      const seconds = Number(timestamp);
      const isFresh =
        timestamp !== "" &&
        Number.isInteger(seconds) &&
        Math.abs(incoming.now.getTime() / 1000 - seconds) <= TOLERANCE_SECONDS;
      const signatures = (incoming.header("webhook-signature") ?? "")
        .split(" ")
        .filter((part) => part.startsWith(SIGNATURE_VERSION))
        .map((part) => part.slice(SIGNATURE_VERSION.length));
      const isSigned = polarSigningKeys(incoming.secret).some((key) => {
        const expected = polarSignature(key, id, timestamp, incoming.body);
        return signatures.some((signature) => timingSafeEqual(signature, expected));
      });
      if (id === "" || !isFresh || !isSigned) {
        throw new ProviderSignatureError("the signature does not match");
      }
      const event = parsedBody(incoming.body);
      return { eventId: id, type: event.type, environment: null, object: objectOf(event) };
    },
    purchaseRef: async (object) => object.id,
    fetchCurrent: (object) => currentOf(object),
    mapToTerms: (current) => termsOf(current as PolarPurchase),
    listRecent: async (since) => {
      const orders = await listAll("/v1/orders/", [["created_after", since.toISOString()]], Order);
      return orders.map((order) =>
        order.subscription_id ? { kind: "subscription", id: order.subscription_id } : { kind: "order", id: order.id },
      );
    },
    cancelSubscription: async (subscriptionId) => {
      await call(
        outbound,
        z.unknown(),
        await request("PATCH", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
          cancel_at_period_end: true,
        }),
      );
    },
    readAccount: async () => {
      const environment = await environmentOf();
      const answer = await call(
        outbound,
        z.object({ items: z.array(z.object({ name: z.string() })) }),
        await request("GET", "/v1/organizations/?limit=1"),
      );
      const label = answer.items[0]?.name ?? "Polar";
      return { label: label.slice(0, LABEL_MAX), environment };
    },
    listCatalog: async () => {
      const products = await listAll("/v1/products/", [["is_archived", "false"]], Product);
      return products.map((product) => {
        const price = product.prices.find((one) => one.amount_type === "fixed");
        const key = `${product.recurring_interval ?? ""}:${product.recurring_interval_count ?? 1}`;
        return {
          ref: product.id,
          name: product.name,
          interval: product.recurring_interval ? (INTERVALS[key] ?? null) : null,
          amount: price?.price_amount ?? null,
          currency: price?.price_currency ?? null,
        };
      });
    },
    createWebhook: async (url) => {
      const created = await call(
        outbound,
        z.object({ id: z.string(), secret: z.string() }),
        await request("POST", "/v1/webhooks/endpoints", {
          url,
          format: "raw",
          events: POLAR_EVENTS,
          api_version: POLAR_API_VERSION,
        }),
      );
      return { id: created.id, secret: created.secret };
    },
    deleteWebhook: async (id) => {
      await discard(outbound, await request("DELETE", `/v1/webhooks/endpoints/${encodeURIComponent(id)}`));
    },
    customerPortalUrl: async ({ customerId }) => {
      const session = await call(
        outbound,
        z.object({ customer_portal_url: z.string() }),
        await request("POST", "/v1/customer-sessions/", { customer_id: customerId }),
      );
      return session.customer_portal_url;
    },
  };
}
