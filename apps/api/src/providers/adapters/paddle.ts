import { createHmac } from "node:crypto";
import type { ProviderEnvironment } from "@marquekey/db/providers";
import type { Interval } from "@marquekey/db/store-settings";
import { z } from "zod";
import { timingSafeEqual } from "../../infra/encoding.ts";
import { OutboundError, type OutboundHttp } from "../../infra/outbound-http.ts";
import {
  ProviderApiError,
  type ProviderCatalogItem,
  type ProviderClient,
  type ProviderObject,
  type ProviderPurchaseTerms,
  ProviderSignatureError,
} from "../../infra/providers.ts";

export const PADDLE_LIVE_API = "https://api.paddle.com";
export const PADDLE_SANDBOX_API = "https://sandbox-api.paddle.com";
export const PADDLE_SIGNATURE_HEADER = "paddle-signature";
export const PADDLE_API_VERSION = 1;
export const PADDLE_EVENTS = [
  "transaction.completed",
  "subscription.created",
  "subscription.activated",
  "subscription.trialing",
  "subscription.updated",
  "subscription.past_due",
  "subscription.paused",
  "subscription.resumed",
  "subscription.canceled",
  "adjustment.created",
  "adjustment.updated",
] as const;

const TOLERANCE_SECONDS = 300;
const REQUIRED_PERMISSIONS = ["transaction.read", "subscription.read", "customer.read", "adjustment.read"];
const PAID_TRANSACTIONS = new Set(["paid", "completed"]);
const TRANSACTIONS_PER_PAGE = 30;
const LIST_PER_PAGE = 200;
const WEBHOOK_DESCRIPTION = "Marquekey licenses";
const INTERVALS: Record<string, Interval> = {
  "month:1": "P1M",
  "month:3": "P3M",
  "month:6": "P6M",
  "month:12": "P1Y",
  "year:1": "P1Y",
};

const amountSchema = z.string().regex(/^-?\d+$/);
const customDataSchema = z.record(z.string(), z.unknown()).nullable();

const priceSchema = z.object({
  id: z.string(),
  product_id: z.string(),
  name: z.string().nullable(),
  description: z.string(),
  billing_cycle: z.object({ interval: z.string(), frequency: z.number().int() }).nullable(),
  unit_price: z.object({ amount: amountSchema, currency_code: z.string() }),
});

const itemSchema = z.object({ price: priceSchema, quantity: z.number().int().positive() });

const adjustmentSchema = z.object({
  id: z.string(),
  action: z.string(),
  status: z.string(),
  transaction_id: z.string(),
  totals: z.object({ total: amountSchema }),
});

const transactionSchema = z.object({
  id: z.string(),
  status: z.string(),
  customer_id: z.string().nullable(),
  subscription_id: z.string().nullable(),
  currency_code: z.string(),
  custom_data: customDataSchema,
  items: z.array(itemSchema).min(1),
  details: z.object({ totals: z.object({ grand_total: amountSchema }) }),
  billed_at: z.string().nullable(),
  created_at: z.string(),
  adjustments: z.array(adjustmentSchema).optional(),
});

const subscriptionSchema = z.object({
  id: z.string(),
  status: z.enum(["active", "canceled", "past_due", "paused", "trialing"]),
  customer_id: z.string(),
  currency_code: z.string(),
  custom_data: customDataSchema,
  started_at: z.string().nullable(),
  created_at: z.string(),
  current_billing_period: z.object({ starts_at: z.string(), ends_at: z.string() }).nullable(),
  scheduled_change: z.object({ action: z.string() }).nullable(),
  items: z.array(itemSchema).min(1),
});

const customerSchema = z.object({ id: z.string(), email: z.string(), name: z.string().nullable() });

const purchaseSchema = z.object({
  subscription: subscriptionSchema.nullable(),
  transactions: z.array(transactionSchema),
  customer: customerSchema,
});

type PaddleTransaction = z.infer<typeof transactionSchema>;
type PaddlePurchase = z.infer<typeof purchaseSchema>;

const pageSchema = z.object({
  data: z.array(z.unknown()),
  meta: z.object({ pagination: z.object({ next: z.string(), has_more: z.boolean() }) }),
});

const rootSchema = z.object({
  data: z.object({
    api: z.object({ environment: z.enum(["production", "sandbox"]) }),
    caller: z.object({
      account: z.object({ id: z.string(), name: z.string() }).nullable(),
      permissions: z.array(z.string()),
    }),
  }),
});

const eventSchema = z.object({
  event_id: z.string().min(1),
  event_type: z.string().min(1),
  occurred_at: z.string(),
  data: z.record(z.string(), z.unknown()),
});

const PADDLE_ID = /^[a-z]+_[a-z\d]+$/;
const idSchema = z.string().regex(PADDLE_ID);

const eventRefsSchema = z.object({
  id: idSchema,
  subscription_id: idSchema.nullable().optional(),
  transaction_id: idSchema.nullable().optional(),
});

const catalogPriceSchema = priceSchema.extend({ product: z.object({ name: z.string() }).optional() });

const notificationSettingSchema = z.object({
  data: z.object({ id: z.string(), endpoint_secret_key: z.string() }),
});

const portalSessionSchema = z.object({
  data: z.object({
    urls: z.object({
      general: z.object({ overview: z.string() }),
      subscriptions: z.array(z.object({ id: z.string(), view_subscription: z.string() })).optional(),
    }),
  }),
});

export function paddleSignature(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}:${body}`).digest("hex");
}

function signatureParts(header: string) {
  const timestamps: string[] = [];
  const signatures: string[] = [];
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "ts") {
      timestamps.push(value);
    }
    if (key === "h1") {
      signatures.push(value);
    }
  }
  return { timestamps, signatures };
}

function assertSigned(header: string | undefined, secret: string, body: string, now: Date) {
  const { timestamps, signatures } = signatureParts(header ?? "");
  const [timestamp] = timestamps;
  if (timestamps.length !== 1 || !timestamp || !/^\d{1,12}$/.test(timestamp)) {
    throw new ProviderSignatureError("the Paddle-Signature header has no timestamp");
  }
  const seconds = Number(timestamp);
  if (Math.abs(now.getTime() / 1000 - seconds) > TOLERANCE_SECONDS) {
    throw new ProviderSignatureError("the timestamp of the Paddle-Signature header is too old");
  }
  const expected = paddleSignature(secret, seconds, body);
  if (!signatures.some((signature) => timingSafeEqual(signature, expected))) {
    throw new ProviderSignatureError("the signature does not match");
  }
}

export function paddleObjectOf(type: string, data: unknown): ProviderObject | null {
  if (!(PADDLE_EVENTS as readonly string[]).includes(type)) {
    return null;
  }
  const parsed = eventRefsSchema.safeParse(data);
  if (!parsed.success) {
    return null;
  }
  const refs = parsed.data;
  if (type.startsWith("subscription.")) {
    return { kind: "subscription", id: refs.id };
  }
  if (refs.subscription_id) {
    return { kind: "subscription", id: refs.subscription_id };
  }
  if (type.startsWith("transaction.")) {
    return { kind: "transaction", id: refs.id };
  }
  return refs.transaction_id ? { kind: "transaction", id: refs.transaction_id } : null;
}

function errorText(status: number, text: string): string {
  const parsed = z.object({ error: z.object({ code: z.string(), detail: z.string() }) }).safeParse(safeJson(text));
  return parsed.success ? `${parsed.data.error.code}: ${parsed.data.error.detail}` : `Paddle answered ${status}`;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parsedAnswer<T>(schema: z.ZodType<T>, answer: unknown, path: string): T {
  const parsed = schema.safeParse(answer);
  if (!parsed.success) {
    throw new ProviderApiError(502, `Paddle answered ${path.split("?")[0]} in a shape this adapter does not read`);
  }
  return parsed.data;
}

function pathId(id: string): string {
  if (!PADDLE_ID.test(id)) {
    throw new ProviderApiError(502, "this is not a Paddle id");
  }
  return id;
}

function intervalOf(cycle: z.infer<typeof priceSchema>["billing_cycle"]): Interval | null {
  return cycle ? (INTERVALS[`${cycle.interval}:${cycle.frequency}`] ?? null) : null;
}

function billedAt(transaction: PaddleTransaction): Date {
  return new Date(transaction.billed_at ?? transaction.created_at);
}

function refundedOf(transaction: PaddleTransaction): number {
  return (transaction.adjustments ?? [])
    .filter((adjustment) => adjustment.action === "refund" && adjustment.status === "approved")
    .reduce((sum, adjustment) => sum + Number(adjustment.totals.total), 0);
}

function tokenOf(...sources: (Record<string, unknown> | null | undefined)[]): string | undefined {
  for (const source of sources) {
    const value = source?.mk;
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

export function paddleTerms(current: unknown): ProviderPurchaseTerms {
  const purchase: PaddlePurchase = purchaseSchema.parse(current);
  const { subscription, customer } = purchase;
  const transactions = [...purchase.transactions].sort((a, b) => billedAt(a).getTime() - billedAt(b).getTime());
  const paid = transactions.filter((transaction) => PAID_TRANSACTIONS.has(transaction.status));
  const first = paid[0] ?? transactions[0];
  const latest = paid.at(-1);
  const item = subscription?.items[0] ?? first?.items[0];
  if (!item) {
    throw new ProviderApiError(502, "the Paddle purchase has no items");
  }
  const charged = paid.filter((transaction) => Number(transaction.details.totals.grand_total) > 0);
  const refundedAmount = paid.reduce((sum, transaction) => sum + refundedOf(transaction), 0);
  const adjustments = paid.flatMap((transaction) => transaction.adjustments ?? []);
  const isTrialing = subscription?.status === "trialing";
  return {
    externalRef: item.price.id,
    quantity: item.quantity,
    isPaid: paid.length > 0 || isTrialing,
    purchasedAt: first ? billedAt(first) : new Date(subscription?.started_at ?? subscription?.created_at ?? 0),
    buyer: { email: customer.email, name: customer.name },
    amount: latest ? Number(latest.details.totals.grand_total) : 0,
    currency: latest?.currency_code ?? subscription?.currency_code ?? item.price.unit_price.currency_code,
    refundedAmount,
    isFullyRefunded:
      charged.length > 0 &&
      charged.every((transaction) => refundedOf(transaction) >= Number(transaction.details.totals.grand_total)),
    isDisputed: adjustments.some(
      (adjustment) => adjustment.action === "chargeback" && adjustment.status === "approved",
    ),
    token: tokenOf(first?.custom_data, subscription?.custom_data),
    subscription: subscription
      ? {
          id: subscription.id,
          customerId: subscription.customer_id,
          status: subscription.status,
          periodEnd: subscription.current_billing_period ? new Date(subscription.current_billing_period.ends_at) : null,
          cancelAtPeriodEnd: subscription.scheduled_change?.action === "cancel",
        }
      : null,
  };
}

function baseOfKey(apiKey: string): string | null {
  if (apiKey.startsWith("pdl_sdbx_")) {
    return PADDLE_SANDBOX_API;
  }
  return apiKey.startsWith("pdl_live_") ? PADDLE_LIVE_API : null;
}

export function paddleClient(apiKey: string, outbound: OutboundHttp): ProviderClient {
  let base: Promise<string> | null = null;

  const send = async (url: string, method: string, body?: unknown): Promise<unknown> => {
    const response = await outbound
      .fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${apiKey}`,
          "paddle-version": String(PADDLE_API_VERSION),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      .catch((error: unknown) => {
        throw error instanceof OutboundError ? new ProviderApiError(503, error.message) : error;
      });
    const text = await response.text();
    if (!response.ok) {
      throw new ProviderApiError(response.status, errorText(response.status, text));
    }
    return text === "" ? null : safeJson(text);
  };

  const readRoot = async (root: string) => {
    const parsed = parsedAnswer(rootSchema, await send(`${root}/`, "GET"), "/");
    if (parsed.data.caller.account === null) {
      throw new ProviderApiError(401, "Paddle did not accept the API key");
    }
    return parsed.data;
  };

  const baseUrl = () => {
    base ??= (async () => {
      const known = baseOfKey(apiKey);
      if (known) {
        return known;
      }
      try {
        await readRoot(PADDLE_LIVE_API);
        return PADDLE_LIVE_API;
      } catch (error) {
        if (error instanceof ProviderApiError && (error.status === 401 || error.status === 403)) {
          return PADDLE_SANDBOX_API;
        }
        throw error;
      }
    })();
    return base;
  };

  const call = async (path: string, method = "GET", body?: unknown) => send(`${await baseUrl()}${path}`, method, body);

  const read = async <T>(schema: z.ZodType<T>, path: string): Promise<T | null> => {
    const answer = await call(path).catch((error: unknown) => {
      if (error instanceof ProviderApiError && error.status === 404) {
        return null;
      }
      throw error;
    });
    if (answer === null) {
      return null;
    }
    return parsedAnswer(z.object({ data: schema }), answer, path).data;
  };

  const listAll = async <T>(schema: z.ZodType<T>, path: string): Promise<T[]> => {
    const root = await baseUrl();
    const items: T[] = [];
    const visited = new Set<string>();
    let url = `${root}${path}`;
    while (!visited.has(url)) {
      visited.add(url);
      const page = parsedAnswer(pageSchema, await send(url, "GET"), path);
      items.push(...page.data.map((entry) => parsedAnswer(schema, entry, path)));
      if (!page.meta.pagination.has_more) {
        return items;
      }
      url = page.meta.pagination.next;
      if (!url.startsWith(`${root}/`)) {
        throw new ProviderApiError(502, "Paddle answered a next page outside its API");
      }
    }
    return items;
  };

  const customerOf = async (id: string | null) => (id ? read(customerSchema, `/customers/${pathId(id)}`) : null);

  const transactionPurchase = async (id: string): Promise<PaddlePurchase | null> => {
    const transaction = await read(transactionSchema, `/transactions/${pathId(id)}?include=adjustments`);
    const customer = transaction ? await customerOf(transaction.customer_id) : null;
    if (!transaction || !customer) {
      return null;
    }
    return { subscription: null, transactions: [transaction], customer };
  };

  const subscriptionPurchase = async (id: string): Promise<PaddlePurchase | null> => {
    const subscription = await read(subscriptionSchema, `/subscriptions/${pathId(id)}`);
    if (!subscription) {
      return null;
    }
    const customer = await customerOf(subscription.customer_id);
    if (!customer) {
      return null;
    }
    const query = new URLSearchParams({
      subscription_id: id,
      status: [...PAID_TRANSACTIONS].join(","),
      include: "adjustments",
      per_page: String(TRANSACTIONS_PER_PAGE),
    });
    const transactions = await listAll(transactionSchema, `/transactions?${query}`);
    return { subscription, transactions, customer };
  };

  return {
    verify: (request) => {
      assertSigned(request.header(PADDLE_SIGNATURE_HEADER), request.secret, request.body, request.now);
      const parsed = eventSchema.safeParse(safeJson(request.body));
      if (!parsed.success) {
        throw new ProviderSignatureError("the body is not a Paddle event");
      }
      const event = parsed.data;
      return {
        eventId: event.event_id,
        type: event.event_type,
        environment: null,
        object: paddleObjectOf(event.event_type, event.data),
      };
    },
    purchaseRef: async (object) => (object.kind === "subscription" || object.kind === "transaction" ? object.id : null),
    fetchCurrent: async (object) => {
      if (object.kind === "subscription") {
        return subscriptionPurchase(object.id);
      }
      return object.kind === "transaction" ? transactionPurchase(object.id) : null;
    },
    mapToTerms: paddleTerms,
    listRecent: async (since) => {
      const query = new URLSearchParams({
        from: since.toISOString(),
        event_type: PADDLE_EVENTS.join(","),
        per_page: String(LIST_PER_PAGE),
      });
      const events = await listAll(eventSchema, `/events?${query}`);
      return events.flatMap((event) => paddleObjectOf(event.event_type, event.data) ?? []);
    },
    cancelSubscription: async (subscriptionId) => {
      await call(`/subscriptions/${pathId(subscriptionId)}/cancel`, "POST", { effective_from: "next_billing_period" });
    },
    readAccount: async () => {
      const root = await readRoot(await baseUrl());
      const granted = new Set(root.caller.permissions);
      const missing = REQUIRED_PERMISSIONS.filter(
        (permission) => !granted.has(permission) && !granted.has(permission.replace(/\.read$/, ".write")),
      );
      if (missing.length > 0) {
        throw new ProviderApiError(403, `the API key lacks ${missing.join(", ")}`);
      }
      const environment: ProviderEnvironment = root.api.environment;
      return { label: root.caller.account?.name ?? "Paddle", environment };
    },
    listCatalog: async () => {
      const query = new URLSearchParams({ include: "product", status: "active", per_page: String(LIST_PER_PAGE) });
      const prices = await listAll(catalogPriceSchema, `/prices?${query}`);
      return prices.map(
        (price): ProviderCatalogItem => ({
          ref: price.id,
          name: [price.product?.name, price.name ?? price.description].filter(Boolean).join(" / "),
          interval: intervalOf(price.billing_cycle),
          amount: Number(price.unit_price.amount),
          currency: price.unit_price.currency_code,
        }),
      );
    },
    createWebhook: async (url) => {
      const created = parsedAnswer(
        notificationSettingSchema,
        await call("/notification-settings", "POST", {
          description: WEBHOOK_DESCRIPTION,
          type: "url",
          destination: url,
          api_version: PADDLE_API_VERSION,
          include_sensitive_fields: false,
          traffic_source: "platform",
          subscribed_events: PADDLE_EVENTS,
        }),
        "/notification-settings",
      );
      return { id: created.data.id, secret: created.data.endpoint_secret_key };
    },
    deleteWebhook: async (id) => {
      await call(`/notification-settings/${pathId(id)}`, "DELETE").catch((error: unknown) => {
        if (!(error instanceof ProviderApiError && error.status === 404)) {
          throw error;
        }
      });
    },
    customerPortalUrl: async ({ customerId, subscriptionId }) => {
      const session = parsedAnswer(
        portalSessionSchema,
        await call(`/customers/${pathId(customerId)}/portal-sessions`, "POST", { subscription_ids: [subscriptionId] }),
        "/portal-sessions",
      );
      const urls = session.data.urls;
      return (
        urls.subscriptions?.find((entry) => entry.id === subscriptionId)?.view_subscription ?? urls.general.overview
      );
    },
  };
}
