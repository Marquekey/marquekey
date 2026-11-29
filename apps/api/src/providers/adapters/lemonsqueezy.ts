import { createHash, createHmac, randomBytes } from "node:crypto";
import type { ProviderSubscriptionStatus } from "@marquekey/db/providers";
import type { Interval } from "@marquekey/db/store-settings";
import { z } from "zod";
import { timingSafeEqual } from "../../infra/encoding.ts";
import type { OutboundHttp } from "../../infra/outbound-http.ts";
import {
  type ProviderClient,
  type ProviderObject,
  type ProviderPurchaseTerms,
  ProviderSignatureError,
} from "../../infra/providers.ts";
import { type ApiRequest, call, callOrNull, dateOf, discard } from "./http.ts";

export const LEMON_SQUEEZY_API = "https://api.lemonsqueezy.com";
export const LEMON_SQUEEZY_TOKEN_KEY = "mk";
export const LEMON_SQUEEZY_SIGNATURE_HEADER = "x-signature";
const TOKEN_SEPARATOR = "~";
const PAGE_SIZE = "100";
const LABEL_MAX = 120;
const SECRET_BYTES = 24;

const ORDER_EVENTS = new Set(["order_created", "order_refunded"]);
const SUBSCRIPTION_EVENTS = new Set([
  "subscription_created",
  "subscription_updated",
  "subscription_cancelled",
  "subscription_resumed",
  "subscription_expired",
  "subscription_paused",
  "subscription_unpaused",
]);
const INVOICE_EVENTS = new Set([
  "subscription_payment_success",
  "subscription_payment_recovered",
  "subscription_payment_refunded",
]);
export const LEMON_SQUEEZY_EVENTS = [...ORDER_EVENTS, ...SUBSCRIPTION_EVENTS, ...INVOICE_EVENTS];

const INITIAL_INVOICE = "initial";
const REFUND_EVENT = "subscription_payment_refunded";
const PAID_ORDER_STATUSES = new Set(["paid", "refunded", "partial_refund"]);
const PAID_INVOICE_STATUSES = new Set(["paid", "refunded", "partial_refund"]);
const SUBSCRIPTION_STATUSES: Record<string, ProviderSubscriptionStatus> = {
  on_trial: "trialing",
  active: "active",
  cancelled: "active",
  paused: "paused",
  past_due: "past_due",
  unpaid: "past_due",
  expired: "canceled",
};
const INTERVALS: Record<string, Interval> = { "month:1": "P1M", "month:3": "P3M", "month:6": "P6M", "year:1": "P1Y" };

const Id = z.union([z.number(), z.string()]).transform(String);
const Moment = z.string().nullable().optional();

const OrderAttributes = z.object({
  customer_id: Id,
  user_name: z.string().nullable().optional(),
  user_email: z.string(),
  currency: z.string(),
  total: z.number(),
  refunded_amount: z.number().nullable().optional(),
  status: z.string(),
  refunded: z.boolean().nullable().optional(),
  first_order_item: z.object({ variant_id: Id }).nullable().optional(),
  created_at: z.string(),
});

const SubscriptionAttributes = z.object({
  order_id: Id,
  customer_id: Id,
  variant_id: Id,
  status: z.string(),
  cancelled: z.boolean().nullable().optional(),
  trial_ends_at: Moment,
  renews_at: Moment,
  ends_at: Moment,
  first_subscription_item: z.object({ quantity: z.number().int().positive() }).nullable().optional(),
  urls: z.object({ customer_portal: z.string().nullable().optional() }).nullable().optional(),
});

const InvoiceAttributes = z.object({
  subscription_id: Id,
  status: z.string(),
  total: z.number(),
  currency: z.string(),
  refunded: z.boolean().nullable().optional(),
  refunded_amount: z.number().nullable().optional(),
  created_at: z.string(),
});

const ItemAttributes = z.object({ quantity: z.number().int().positive() });
const StoreAttributes = z.object({ name: z.string() });
const VariantAttributes = z.object({
  product_id: Id,
  name: z.string(),
  price: z.number().nullable().optional(),
  is_subscription: z.boolean().nullable().optional(),
  interval: z.string().nullable().optional(),
  interval_count: z.number().nullable().optional(),
});
const ProductAttributes = z.object({ name: z.string() });

function resourceOf<T extends z.ZodType>(attributes: T) {
  return z.object({ type: z.string(), id: Id, attributes });
}

const Order = resourceOf(OrderAttributes);
const Subscription = resourceOf(SubscriptionAttributes);
const Invoice = resourceOf(InvoiceAttributes);
type OrderRow = z.infer<typeof Order>;
type SubscriptionRow = z.infer<typeof Subscription>;
type InvoiceRow = z.infer<typeof Invoice>;

const Envelope = z.object({
  meta: z.object({
    event_name: z.string(),
    test_mode: z.boolean().nullable().optional(),
    custom_data: z.record(z.string(), z.unknown()).nullable().optional(),
  }),
  data: z.object({ type: z.string(), id: Id, attributes: z.record(z.string(), z.unknown()) }),
});

const Created = z.object({ created_at: z.string() });

interface LemonSqueezyPurchase {
  order: OrderRow;
  quantity: number;
  subscription: SubscriptionRow | null;
  invoices: InvoiceRow[];
  token: string | undefined;
}

export function lemonSqueezySignature(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

function withToken(id: string, token: string | undefined): string {
  return token === undefined ? id : `${id}${TOKEN_SEPARATOR}${token}`;
}

function splitObject(object: ProviderObject): { id: string; token: string | undefined } {
  const at = object.id.indexOf(TOKEN_SEPARATOR);
  return at < 0 ? { id: object.id, token: undefined } : { id: object.id.slice(0, at), token: object.id.slice(at + 1) };
}

function parsedBody(body: string): z.infer<typeof Envelope> {
  try {
    return Envelope.parse(JSON.parse(body));
  } catch {
    throw new ProviderSignatureError("the body is not a Lemon Squeezy event");
  }
}

function objectOf(event: z.infer<typeof Envelope>, token: string | undefined): ProviderObject | null {
  const name = event.meta.event_name;
  const { data } = event;
  if (ORDER_EVENTS.has(name) && data.type === "orders") {
    return { kind: "order", id: withToken(data.id, token) };
  }
  const ofSubscription = z.object({ order_id: Id }).safeParse(data.attributes);
  if (SUBSCRIPTION_EVENTS.has(name) && data.type === "subscriptions" && ofSubscription.success) {
    return { kind: "order", id: withToken(ofSubscription.data.order_id, token) };
  }
  const ofInvoice = z.object({ subscription_id: Id, billing_reason: z.string().optional() }).safeParse(data.attributes);
  const isFirstPayment =
    ofInvoice.success && ofInvoice.data.billing_reason === INITIAL_INVOICE && name !== REFUND_EVENT;
  if (INVOICE_EVENTS.has(name) && data.type === "subscription-invoices" && ofInvoice.success && !isFirstPayment) {
    return { kind: "subscription", id: withToken(ofInvoice.data.subscription_id, token) };
  }
  return null;
}

function environmentOf(event: z.infer<typeof Envelope>) {
  const testMode = event.meta.test_mode ?? event.data.attributes.test_mode;
  if (typeof testMode !== "boolean") {
    return null;
  }
  return testMode ? "sandbox" : "production";
}

function periodEndOf(subscription: SubscriptionRow): Date | null {
  const { attributes } = subscription;
  if (attributes.status === "on_trial") {
    return dateOf(attributes.trial_ends_at) ?? dateOf(attributes.renews_at);
  }
  if (attributes.status === "cancelled" || attributes.status === "expired") {
    return dateOf(attributes.ends_at) ?? dateOf(attributes.renews_at);
  }
  return dateOf(attributes.renews_at);
}

function refundedOf(payment: { total: number; refunded?: boolean | null; refunded_amount?: number | null }) {
  return Math.round(payment.refunded_amount ?? (payment.refunded ? payment.total : 0));
}

function paymentsOf(purchase: LemonSqueezyPurchase) {
  const { order } = purchase;
  const paid = purchase.invoices.filter((invoice) => PAID_INVOICE_STATUSES.has(invoice.attributes.status));
  const latest = paid.reduce<InvoiceRow | null>(
    (last, invoice) => (last === null || invoice.attributes.created_at > last.attributes.created_at ? invoice : last),
    null,
  );
  if (purchase.subscription === null || latest === null) {
    return {
      amount: Math.round(order.attributes.total),
      currency: order.attributes.currency,
      refundedAmount: refundedOf(order.attributes),
      isFullyRefunded: order.attributes.refunded === true || order.attributes.status === "refunded",
    };
  }
  return {
    amount: Math.round(latest.attributes.total),
    currency: latest.attributes.currency,
    refundedAmount: paid.reduce((sum, invoice) => sum + refundedOf(invoice.attributes), 0),
    isFullyRefunded: paid.every(
      (invoice) => invoice.attributes.refunded === true || invoice.attributes.status === "refunded",
    ),
  };
}

export function lemonSqueezyClient(apiKey: string, outbound: OutboundHttp): ProviderClient {
  const request = (method: ApiRequest["method"], path: string, body?: unknown): ApiRequest => ({
    method,
    url: `${LEMON_SQUEEZY_API}${path}`,
    headers: {
      accept: "application/vnd.api+json",
      "content-type": "application/vnd.api+json",
      authorization: `Bearer ${apiKey}`,
    },
    body,
  });

  const listAll = async <T extends z.ZodType>(
    path: string,
    filter: Record<string, string>,
    item: T,
    isPast: (row: z.infer<T>) => boolean = () => false,
  ): Promise<z.infer<T>[]> => {
    const rows: z.infer<T>[] = [];
    const Page = z.object({
      data: z.array(item),
      meta: z.object({ page: z.object({ lastPage: z.number() }) }).optional(),
    });
    for (let page = 1; ; page += 1) {
      const query = new URLSearchParams({ ...filter, "page[number]": String(page), "page[size]": PAGE_SIZE });
      const answer = await call(outbound, Page, request("GET", `${path}?${query}`));
      const fresh = answer.data.filter((row) => !isPast(row));
      rows.push(...fresh);
      const isLast = answer.meta === undefined || page >= answer.meta.page.lastPage;
      if (isLast || fresh.length < answer.data.length || answer.data.length === 0) {
        return rows;
      }
    }
  };

  const subscriptionOf = async (id: string) =>
    (
      await callOrNull(
        outbound,
        z.object({ data: Subscription }),
        request("GET", `/v1/subscriptions/${encodeURIComponent(id)}`),
      )
    )?.data ?? null;

  const stores = () => listAll("/v1/stores", {}, resourceOf(StoreAttributes));

  const testMode = async () => {
    const me = await call(
      outbound,
      z.object({ meta: z.object({ test_mode: z.boolean().optional() }).optional() }),
      request("GET", "/v1/users/me"),
    );
    return me.meta?.test_mode === true;
  };

  return {
    tokenInWebhookOnly: true,
    verify: (incoming) => {
      const signature = incoming.header(LEMON_SQUEEZY_SIGNATURE_HEADER) ?? "";
      if (!timingSafeEqual(signature, lemonSqueezySignature(incoming.secret, incoming.body))) {
        throw new ProviderSignatureError("the signature does not match");
      }
      const event = parsedBody(incoming.body);
      const custom = event.meta.custom_data?.[LEMON_SQUEEZY_TOKEN_KEY];
      return {
        eventId: createHash("sha256").update(incoming.body).digest("hex"),
        type: event.meta.event_name,
        environment: environmentOf(event),
        object: objectOf(event, typeof custom === "string" ? custom : undefined),
      };
    },
    purchaseRef: async (object) => {
      const { id } = splitObject(object);
      if (object.kind === "order") {
        return id;
      }
      return (await subscriptionOf(id))?.attributes.order_id ?? null;
    },
    fetchCurrent: async (object) => {
      const { id, token } = splitObject(object);
      const orderId = object.kind === "order" ? id : (await subscriptionOf(id))?.attributes.order_id;
      if (orderId === undefined) {
        return null;
      }
      const order = await callOrNull(
        outbound,
        z.object({ data: Order }),
        request("GET", `/v1/orders/${encodeURIComponent(orderId)}`),
      );
      if (order === null) {
        return null;
      }
      const filter = { "filter[order_id]": orderId };
      const [items, subscriptions] = await Promise.all([
        listAll("/v1/order-items", filter, resourceOf(ItemAttributes)),
        listAll("/v1/subscriptions", filter, Subscription),
      ]);
      const subscription = subscriptions[0] ?? null;
      const invoices =
        subscription === null
          ? []
          : await listAll("/v1/subscription-invoices", { "filter[subscription_id]": subscription.id }, Invoice);
      const purchase: LemonSqueezyPurchase = {
        order: order.data,
        quantity: items[0]?.attributes.quantity ?? 1,
        subscription,
        invoices,
        token,
      };
      return purchase;
    },
    mapToTerms: (current): ProviderPurchaseTerms => {
      const purchase = current as LemonSqueezyPurchase;
      const { order, subscription } = purchase;
      const attributes = order.attributes;
      return {
        externalRef: subscription?.attributes.variant_id ?? attributes.first_order_item?.variant_id ?? "",
        quantity: subscription?.attributes.first_subscription_item?.quantity ?? purchase.quantity,
        isPaid: PAID_ORDER_STATUSES.has(attributes.status),
        purchasedAt: dateOf(attributes.created_at) ?? new Date(0),
        buyer: { email: attributes.user_email, name: attributes.user_name ?? null },
        ...paymentsOf(purchase),
        isDisputed: false,
        token: purchase.token,
        subscription:
          subscription === null
            ? null
            : {
                id: subscription.id,
                customerId: subscription.attributes.customer_id,
                status: SUBSCRIPTION_STATUSES[subscription.attributes.status] ?? "past_due",
                periodEnd: periodEndOf(subscription),
                cancelAtPeriodEnd:
                  subscription.attributes.cancelled === true || subscription.attributes.status === "cancelled",
              },
      };
    },
    listRecent: async (since) => {
      const isPast = (row: { attributes: z.infer<typeof Created> }) =>
        (dateOf(row.attributes.created_at) ?? since) < since;
      const [orders, invoices] = await Promise.all([
        listAll("/v1/orders", {}, resourceOf(Created), isPast),
        listAll("/v1/subscription-invoices", {}, resourceOf(Created.extend({ subscription_id: Id })), isPast),
      ]);
      return [
        ...orders.map((order) => ({ kind: "order", id: order.id })),
        ...invoices.map((invoice) => ({ kind: "subscription", id: invoice.attributes.subscription_id })),
      ];
    },
    cancelSubscription: async (subscriptionId) => {
      await call(outbound, z.unknown(), request("DELETE", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`));
    },
    readAccount: async () => {
      const [isTest, all] = await Promise.all([testMode(), stores()]);
      const label = all.map((store) => store.attributes.name).join(", ") || "Lemon Squeezy";
      return { label: label.slice(0, LABEL_MAX), environment: isTest ? "sandbox" : "production" };
    },
    listCatalog: async () => {
      const [variants, products] = await Promise.all([
        listAll("/v1/variants", {}, resourceOf(VariantAttributes)),
        listAll("/v1/products", {}, resourceOf(ProductAttributes)),
      ]);
      const names = new Map(products.map((product) => [product.id, product.attributes.name]));
      return variants.map((variant) => {
        const { attributes } = variant;
        const product = names.get(attributes.product_id);
        const key = `${attributes.interval ?? ""}:${attributes.interval_count ?? 1}`;
        return {
          ref: variant.id,
          name: product ? `${product} (${attributes.name})` : attributes.name,
          interval: attributes.is_subscription ? (INTERVALS[key] ?? null) : null,
          amount: attributes.price ?? null,
          currency: null,
        };
      });
    },
    createWebhook: async (url) => {
      const [isTest, all] = await Promise.all([testMode(), stores()]);
      if (all.length === 0) {
        return null;
      }
      const secret = randomBytes(SECRET_BYTES).toString("base64url");
      const ids: string[] = [];
      try {
        for (const store of all) {
          const created = await call(
            outbound,
            z.object({ data: z.object({ id: Id }) }),
            request("POST", "/v1/webhooks", {
              data: {
                type: "webhooks",
                attributes: { url, events: LEMON_SQUEEZY_EVENTS, secret, test_mode: isTest },
                relationships: { store: { data: { type: "stores", id: store.id } } },
              },
            }),
          );
          ids.push(created.data.id);
        }
      } catch (error) {
        await Promise.allSettled(
          ids.map((id) => discard(outbound, request("DELETE", `/v1/webhooks/${encodeURIComponent(id)}`))),
        );
        throw error;
      }
      return { id: ids.join(","), secret };
    },
    deleteWebhook: async (id) => {
      for (const one of id.split(",")) {
        await discard(outbound, request("DELETE", `/v1/webhooks/${encodeURIComponent(one)}`));
      }
    },
    customerPortalUrl: async ({ subscriptionId }) =>
      (await subscriptionOf(subscriptionId))?.attributes.urls?.customer_portal ?? null,
  };
}
