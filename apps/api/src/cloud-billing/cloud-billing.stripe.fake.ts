import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { OutboundFetch } from "../infra/outbound-http.ts";
import {
  createStripeClient,
  type FormParams,
  type FormValue,
  STRIPE_API,
  STRIPE_VERSION,
  StripeApiError,
  type StripeClient,
  type StripeEventObject,
  signWebhookPayload,
} from "./cloud-billing.stripe.ts";

export type FakeCard = "ok" | "declined";
export type FakeSubscriptionStatus =
  | "incomplete"
  | "incomplete_expired"
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "unpaid"
  | "paused";

type Json = Record<string, unknown>;
type Method = "GET" | "POST" | "DELETE";

interface PriceRecord {
  id: string;
  productId: string;
  unitAmount: number;
  currency: string;
  interval: string;
}

interface ItemRecord {
  id: string;
  quantity: number;
  price: PriceRecord;
}

interface SubscriptionRecord {
  id: string;
  customer: string;
  status: FakeSubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  canceledAt: number | null;
  created: number;
  periodStart: number;
  periodEnd: number;
  items: ItemRecord[];
  latestInvoice: string | null;
  metadata: Record<string, string>;
}

interface PaymentError {
  type: string;
  code: string;
  decline_code: string;
  message: string;
}

interface IntentRecord {
  id: string;
  customer: string;
  amount: number;
  currency: string;
  status: string;
  error: PaymentError | null;
  chargeId: string | null;
  created: number;
}

interface ChargeRecord {
  id: string;
  customer: string;
  amount: number;
  amountRefunded: number;
  currency: string;
  paymentIntentId: string;
  created: number;
}

interface InvoiceRecord {
  id: string;
  customer: string;
  subscription: string | null;
  amountDue: number;
  currency: string;
  status: "open" | "paid";
  paymentIntentId: string | null;
  created: number;
}

interface SessionRecord {
  id: string;
  customer: string | null;
  clientReferenceId: string | null;
  status: "open" | "complete" | "expired";
  subscriptionId: string | null;
  lines: { price: PriceRecord; quantity: number }[];
  subscriptionMetadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string | null;
  created: number;
}

interface EndpointRecord {
  id: string;
  url: string;
  enabledEvents: string[];
  status: "enabled" | "disabled";
  secret: string;
  metadata: Record<string, string>;
  created: number;
}

interface Proration {
  subscription: string;
  amount: number;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

const PERIOD_SECONDS = 30 * 24 * 3600;
const CARD_DECLINED: PaymentError = {
  type: "card_error",
  code: "card_declined",
  decline_code: "generic_decline",
  message: "Your card was declined.",
};

function text(value: FormValue): string | undefined {
  return value === undefined || value === null || typeof value === "object" ? undefined : String(value);
}

function integer(value: FormValue): number | undefined {
  const raw = text(value);
  return raw === undefined || raw === "" ? undefined : Number(raw);
}

function flag(value: FormValue): boolean | undefined {
  return text(value) === undefined ? undefined : value === true || value === "true";
}

function record(value: FormValue): FormParams {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function list(value: FormValue): FormValue[] {
  return Array.isArray(value) ? value : [];
}

function stringMap(value: FormValue): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value)).map(([key, item]) => [key, text(item) ?? ""]));
}

function invalid(message: string, param?: string, code = "parameter_invalid_empty") {
  return new StripeApiError(400, { type: "invalid_request_error", code, message, param });
}

function required(value: string | undefined, param: string): string {
  if (value === undefined || value === "") {
    throw invalid(`Missing required param: ${param}.`, param, "parameter_missing");
  }
  return value;
}

function missing(kind: string, id: string) {
  return new StripeApiError(404, {
    type: "invalid_request_error",
    code: "resource_missing",
    message: `No such ${kind}: '${id}'`,
    param: kind,
  });
}

function declined() {
  return new StripeApiError(402, {
    type: CARD_DECLINED.type,
    code: CARD_DECLINED.code,
    declineCode: CARD_DECLINED.decline_code,
    message: CARD_DECLINED.message,
  });
}

function nestForm(entries: Iterable<[string, string]>): FormParams {
  const root: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    const path = key.match(/[^[\]]+|\[\]/g)?.map((token) => (token === "[]" ? "" : token)) ?? [key];
    let node = root;
    for (const [index, token] of path.entries()) {
      const slot = token === "" ? String(Object.keys(node).length) : token;
      if (index === path.length - 1) {
        node[slot] = value;
        break;
      }
      const child = node[slot];
      node[slot] = typeof child === "object" && child !== null ? child : {};
      node = node[slot] as Record<string, unknown>;
    }
  }
  const normalize = (value: unknown): FormValue => {
    if (typeof value !== "object" || value === null) {
      return value as FormValue;
    }
    const entriesOf = Object.entries(value).map(([key, item]) => [key, normalize(item)] as const);
    const isArray = entriesOf.length > 0 && entriesOf.every(([key]) => /^\d+$/.test(key));
    return isArray
      ? entriesOf.sort((a, b) => Number(a[0]) - Number(b[0])).map(([, item]) => item)
      : Object.fromEntries(entriesOf);
  };
  return normalize(root) as FormParams;
}

const StoreEntries = z.array(z.tuple([z.string(), z.unknown()])).optional();

const FakeStripeMaps = z.strictObject({
  customers: StoreEntries,
  products: StoreEntries,
  prices: StoreEntries,
  subscriptions: StoreEntries,
  sessions: StoreEntries,
  invoices: StoreEntries,
  intents: StoreEntries,
  charges: StoreEntries,
  refunds: StoreEntries,
  endpoints: StoreEntries,
  portalConfigurations: StoreEntries,
  portalSessions: StoreEntries,
  idempotent: StoreEntries,
});

const FAKE_STRIPE_STORES = FakeStripeMaps.keyof().options;

export const FakeStripeSnapshotSchema = z.strictObject({
  secretKey: z.string(),
  accountId: z.string(),
  card: z.enum(["ok", "declined"]),
  prorations: z.array(z.strictObject({ subscription: z.string(), amount: z.number() })),
  maps: FakeStripeMaps,
});

export type FakeStripeSnapshot = z.infer<typeof FakeStripeSnapshotSchema>;

export interface FakeStripeOptions {
  now?: () => Date;
  secretKey?: string;
  accountId?: string;
  snapshot?: FakeStripeSnapshot;
}

export function createFakeStripe(options: FakeStripeOptions = {}) {
  const now = options.now ?? (() => new Date());
  const secretKey = options.snapshot?.secretKey ?? options.secretKey ?? "sk_test_fake";
  const accountId = options.snapshot?.accountId ?? options.accountId ?? "acct_fake0000000001";
  const seconds = () => Math.floor(now().getTime() / 1000);
  const stripeId = (prefix: string) => `${prefix}_${randomBytes(9).toString("hex")}`;

  const customers = new Map<string, Json>();
  const products = new Map<string, Json>();
  const prices = new Map<string, PriceRecord>();
  const subscriptions = new Map<string, SubscriptionRecord>();
  const sessions = new Map<string, SessionRecord>();
  const invoices = new Map<string, InvoiceRecord>();
  const intents = new Map<string, IntentRecord>();
  const charges = new Map<string, ChargeRecord>();
  const refunds = new Map<string, Json>();
  const endpoints = new Map<string, EndpointRecord>();
  const portalConfigurations = new Map<string, Json>();
  const portalSessions = new Map<string, Json>();
  const pendingProrations: Proration[] = [];
  const idempotent = new Map<string, { fingerprint: string; result: string }>();
  const requests: RecordedRequest[] = [];
  let card: FakeCard = options.snapshot?.card ?? "ok";
  const stores: Record<(typeof FAKE_STRIPE_STORES)[number], Map<string, unknown>> = {
    customers,
    products,
    prices,
    subscriptions,
    sessions,
    invoices,
    intents,
    charges,
    refunds,
    endpoints,
    portalConfigurations,
    portalSessions,
    idempotent,
  };
  for (const name of FAKE_STRIPE_STORES) {
    for (const [id, value] of options.snapshot?.maps[name] ?? []) {
      stores[name].set(id, value);
    }
  }
  pendingProrations.push(...(options.snapshot?.prorations ?? []));

  const base = (prefix: string, object: string, extra: Json = {}): Json => ({
    id: stripeId(prefix),
    object,
    created: seconds(),
    livemode: false,
    ...extra,
  });

  const find = <T>(map: Map<string, T>, kind: string, id: string): T => {
    const found = map.get(id);
    if (!found) {
      throw missing(kind, id);
    }
    return found;
  };

  const page = (data: unknown[], url: string) => ({ object: "list", url, has_more: false, data });

  const totalOf = (items: ItemRecord[]) => items.reduce((sum, item) => sum + item.price.unitAmount * item.quantity, 0);
  const remainingFraction = (subscription: SubscriptionRecord) =>
    Math.max(
      0,
      Math.min(1, (subscription.periodEnd - seconds()) / (subscription.periodEnd - subscription.periodStart)),
    );

  const productJson = (id: string) => find(products, "product", id);

  const priceJson = (price: PriceRecord, expandProduct: boolean) => ({
    id: price.id,
    object: "price",
    active: true,
    created: seconds(),
    livemode: false,
    currency: price.currency,
    unit_amount: price.unitAmount,
    type: "recurring",
    recurring: { interval: price.interval, interval_count: 1 },
    product: expandProduct ? productJson(price.productId) : price.productId,
  });

  const subscriptionJson = (subscription: SubscriptionRecord, expandProduct = false): Json => ({
    id: subscription.id,
    object: "subscription",
    status: subscription.status,
    customer: subscription.customer,
    cancel_at_period_end: subscription.cancelAtPeriodEnd,
    cancel_at: null,
    canceled_at: subscription.canceledAt,
    collection_method: "charge_automatically",
    created: subscription.created,
    start_date: subscription.created,
    livemode: false,
    metadata: subscription.metadata,
    latest_invoice: subscription.latestInvoice,
    items: page(
      subscription.items.map((item) => ({
        id: item.id,
        object: "subscription_item",
        created: subscription.created,
        quantity: item.quantity,
        subscription: subscription.id,
        metadata: {},
        current_period_start: subscription.periodStart,
        current_period_end: subscription.periodEnd,
        price: priceJson(item.price, expandProduct),
      })),
      `/v1/subscription_items?subscription=${subscription.id}`,
    ),
  });

  const sessionJson = (session: SessionRecord): Json => ({
    id: session.id,
    object: "checkout.session",
    mode: "subscription",
    status: session.status,
    payment_status: session.status === "complete" ? "paid" : "unpaid",
    client_reference_id: session.clientReferenceId,
    customer: session.customer,
    subscription: session.subscriptionId,
    success_url: session.successUrl,
    cancel_url: session.cancelUrl,
    url: session.status === "open" ? `https://checkout.stripe.test/c/pay/${session.id}` : null,
    created: session.created,
    livemode: false,
    metadata: {},
  });

  const invoiceJson = (invoice: InvoiceRecord): Json => ({
    id: invoice.id,
    object: "invoice",
    status: invoice.status,
    customer: invoice.customer,
    currency: invoice.currency,
    amount_due: invoice.status === "paid" ? 0 : invoice.amountDue,
    amount_paid: invoice.status === "paid" ? invoice.amountDue : 0,
    created: invoice.created,
    livemode: false,
    last_finalization_error: null,
    parent: invoice.subscription
      ? {
          type: "subscription_details",
          quote_details: null,
          subscription_details: {
            subscription: invoice.subscription,
            metadata: subscriptions.get(invoice.subscription)?.metadata ?? {},
          },
        }
      : null,
  });

  const intentJson = (intent: IntentRecord): Json => ({
    id: intent.id,
    object: "payment_intent",
    amount: intent.amount,
    currency: intent.currency,
    customer: intent.customer,
    status: intent.status,
    latest_charge: intent.chargeId,
    last_payment_error: intent.error,
    created: intent.created,
    livemode: false,
  });

  const chargeJson = (charge: ChargeRecord): Json => ({
    id: charge.id,
    object: "charge",
    amount: charge.amount,
    amount_refunded: charge.amountRefunded,
    refunded: charge.amountRefunded >= charge.amount,
    disputed: false,
    currency: charge.currency,
    customer: charge.customer,
    payment_intent: charge.paymentIntentId,
    created: charge.created,
    livemode: false,
  });

  const endpointJson = (endpoint: EndpointRecord, withSecret: boolean): Json => ({
    id: endpoint.id,
    object: "webhook_endpoint",
    url: endpoint.url,
    status: endpoint.status,
    enabled_events: endpoint.enabledEvents,
    api_version: null,
    metadata: endpoint.metadata,
    created: endpoint.created,
    livemode: false,
    ...(withSecret ? { secret: endpoint.secret } : {}),
  });

  const collect = (
    customer: string,
    amount: number,
    currency: string,
    subscription: string | null,
    mode: "charge" | "requires_action" = "charge",
  ): InvoiceRecord => {
    const invoice: InvoiceRecord = {
      id: stripeId("in"),
      customer,
      subscription,
      amountDue: amount,
      currency,
      status: "paid",
      paymentIntentId: null,
      created: seconds(),
    };
    invoices.set(invoice.id, invoice);
    if (amount <= 0) {
      return invoice;
    }
    const intent: IntentRecord = {
      id: stripeId("pi"),
      customer,
      amount,
      currency,
      status: "succeeded",
      error: null,
      chargeId: null,
      created: seconds(),
    };
    intents.set(intent.id, intent);
    invoice.paymentIntentId = intent.id;
    if (mode === "requires_action") {
      intent.status = "requires_action";
      invoice.status = "open";
      return invoice;
    }
    if (card === "declined") {
      intent.status = "requires_payment_method";
      intent.error = CARD_DECLINED;
      invoice.status = "open";
      return invoice;
    }
    const charge: ChargeRecord = {
      id: stripeId("ch"),
      customer,
      amount,
      amountRefunded: 0,
      currency,
      paymentIntentId: intent.id,
      created: seconds(),
    };
    charges.set(charge.id, charge);
    intent.chargeId = charge.id;
    return invoice;
  };

  const resolvePrice = (raw: FormParams): PriceRecord => {
    const existing = text(raw.price);
    if (existing) {
      return find(prices, "price", existing);
    }
    const data = record(raw.price_data);
    const productId = text(data.product);
    if (productId) {
      productJson(productId);
    }
    const inline = record(data.product_data);
    let ownerId = productId;
    if (!ownerId) {
      const product = base("prod", "product", {
        active: true,
        name: required(text(inline.name), "price_data[product_data][name]"),
        metadata: stringMap(inline.metadata),
      });
      products.set(String(product.id), product);
      ownerId = String(product.id);
    }
    const unitAmount = integer(data.unit_amount);
    if (unitAmount === undefined || unitAmount < 0) {
      throw invalid("Missing required param: price_data[unit_amount].", "price_data[unit_amount]", "parameter_missing");
    }
    const price: PriceRecord = {
      id: stripeId("price"),
      productId: ownerId,
      unitAmount,
      currency: required(text(data.currency), "price_data[currency]").toLowerCase(),
      interval: text(record(data.recurring).interval) ?? "month",
    };
    prices.set(price.id, price);
    return price;
  };

  const applyItems = (current: ItemRecord[], changes: FormValue[]): ItemRecord[] => {
    const next = current.map((item) => ({ ...item }));
    for (const change of changes.map(record)) {
      const itemId = text(change.id);
      const index = next.findIndex((item) => item.id === itemId);
      if (itemId && index === -1) {
        throw invalid(`Invalid subscription item: ${itemId}`, "items", "resource_missing");
      }
      if (index !== -1 && flag(change.deleted)) {
        next.splice(index, 1);
        continue;
      }
      const item = next[index];
      const quantity = integer(change.quantity);
      if (item) {
        item.quantity = quantity ?? item.quantity;
        item.price = change.price || change.price_data ? resolvePrice(change) : item.price;
        continue;
      }
      next.push({ id: stripeId("si"), quantity: quantity ?? 1, price: resolvePrice(change) });
    }
    if (next.length === 0) {
      throw invalid("A subscription must have at least one item.", "items");
    }
    return next;
  };

  const stored = (map: Map<string, Json>, kind: string, id: string) => find(map, kind, id);

  const routes: {
    method: Method;
    pattern: RegExp;
    handle: (request: { params: FormParams; id: string }) => unknown;
  }[] = [];
  const route = (method: Method, pattern: string, handle: (request: { params: FormParams; id: string }) => unknown) => {
    routes.push({ method, pattern: new RegExp(`^${pattern}$`), handle });
  };

  route("GET", "/v1/account", () => ({
    id: accountId,
    object: "account",
    type: "standard",
    country: "US",
    charges_enabled: true,
  }));

  route("POST", "/v1/webhook_endpoints", ({ params }) => {
    const events = list(params.enabled_events).map((event) => String(event));
    if (events.length === 0) {
      throw invalid("Missing required param: enabled_events.", "enabled_events", "parameter_missing");
    }
    const endpoint: EndpointRecord = {
      id: stripeId("we"),
      url: required(text(params.url), "url"),
      enabledEvents: events,
      status: "enabled",
      secret: `whsec_${randomBytes(24).toString("hex")}`,
      metadata: stringMap(params.metadata),
      created: seconds(),
    };
    endpoints.set(endpoint.id, endpoint);
    return endpointJson(endpoint, true);
  });
  route("GET", "/v1/webhook_endpoints/([^/]+)", ({ id }) =>
    endpointJson(find(endpoints, "webhook_endpoint", id), false),
  );
  route("POST", "/v1/webhook_endpoints/([^/]+)", ({ params, id }) => {
    const endpoint = find(endpoints, "webhook_endpoint", id);
    endpoint.url = text(params.url) ?? endpoint.url;
    if (params.enabled_events !== undefined) {
      endpoint.enabledEvents = list(params.enabled_events).map((event) => String(event));
    }
    if (params.disabled !== undefined) {
      endpoint.status = flag(params.disabled) ? "disabled" : "enabled";
    }
    return endpointJson(endpoint, false);
  });
  route("DELETE", "/v1/webhook_endpoints/([^/]+)", ({ id }) => {
    find(endpoints, "webhook_endpoint", id);
    endpoints.delete(id);
    return { id, object: "webhook_endpoint", deleted: true };
  });

  route("POST", "/v1/customers", ({ params }) => {
    const customer = base("cus", "customer", {
      email: text(params.email) ?? null,
      name: text(params.name) ?? null,
      metadata: stringMap(params.metadata),
      balance: 0,
    });
    customers.set(String(customer.id), customer);
    return customer;
  });

  route("GET", "/v1/customers/([^/]+)", ({ id }) => find(customers, "customer", id));

  route("POST", "/v1/products", ({ params }) => {
    const product = base("prod", "product", {
      active: true,
      name: required(text(params.name), "name"),
      metadata: stringMap(params.metadata),
    });
    products.set(String(product.id), product);
    return product;
  });
  route("GET", "/v1/products/([^/]+)", ({ id }) => productJson(id));

  route("POST", "/v1/checkout/sessions", ({ params }) => {
    if (text(params.mode) !== "subscription") {
      throw invalid("Only mode=subscription is supported.", "mode", "parameter_invalid_enum");
    }
    const customer = text(params.customer) ?? null;
    if (customer) {
      find(customers, "customer", customer);
    }
    const lines = list(params.line_items).map((raw) => {
      const line = record(raw);
      return { price: resolvePrice(line), quantity: integer(line.quantity) ?? 1 };
    });
    if (lines.length === 0) {
      throw invalid("Missing required param: line_items.", "line_items", "parameter_missing");
    }
    const session: SessionRecord = {
      id: stripeId("cs_test"),
      customer,
      clientReferenceId: text(params.client_reference_id) ?? null,
      status: "open",
      subscriptionId: null,
      lines,
      subscriptionMetadata: stringMap(record(params.subscription_data).metadata),
      successUrl: required(text(params.success_url), "success_url"),
      cancelUrl: text(params.cancel_url) ?? null,
      created: seconds(),
    };
    sessions.set(session.id, session);
    return sessionJson(session);
  });

  route("GET", "/v1/checkout/sessions", ({ params }) => {
    const customer = text(params.customer);
    const status = text(params.status);
    const data = [...sessions.values()]
      .filter((session) => customer === undefined || session.customer === customer)
      .filter((session) => status === undefined || session.status === status)
      .map(sessionJson);
    return page(data, "/v1/checkout/sessions");
  });
  route("POST", "/v1/checkout/sessions/([^/]+)/expire", ({ id }) => {
    const session = find(sessions, "checkout.session", id);
    if (session.status !== "open") {
      throw invalid(
        `Only Checkout Sessions with a status of open can be expired.`,
        undefined,
        "checkout_session_closed",
      );
    }
    session.status = "expired";
    return sessionJson(session);
  });

  route("GET", "/v1/subscriptions", ({ params }) => {
    const customer = required(text(params.customer), "customer");
    const status = text(params.status);
    const limit = integer(params.limit) ?? 10;
    const expandProduct = list(params.expand).some((entry) => String(entry).endsWith("items.data.price.product"));
    const data = [...subscriptions.values()]
      .filter((subscription) => subscription.customer === customer)
      .filter(
        (subscription) =>
          (status ?? "live") === "all" ||
          (status ? subscription.status === status : subscription.status !== "canceled"),
      )
      .slice(0, limit)
      .map((subscription) => subscriptionJson(subscription, expandProduct));
    return page(data, "/v1/subscriptions");
  });
  route("GET", "/v1/subscriptions/([^/]+)", ({ params, id }) =>
    subscriptionJson(
      find(subscriptions, "subscription", id),
      list(params.expand).some((entry) => String(entry).endsWith("items.data.price.product")),
    ),
  );
  route("POST", "/v1/subscriptions/([^/]+)", ({ params, id }) => {
    const subscription = find(subscriptions, "subscription", id);
    if (subscription.status === "canceled") {
      throw invalid(
        "A canceled subscription can only update its cancellation_details and metadata.",
        undefined,
        "resource_already_canceled",
      );
    }
    const nextItems =
      params.items === undefined ? subscription.items : applyItems(subscription.items, list(params.items));
    const proration = Math.round((totalOf(nextItems) - totalOf(subscription.items)) * remainingFraction(subscription));
    const behavior = text(params.proration_behavior) ?? "create_prorations";
    const invoiceNow = behavior === "always_invoice" && proration > 0;
    if (invoiceNow && card === "declined" && text(params.payment_behavior) === "error_if_incomplete") {
      throw declined();
    }
    subscription.items = nextItems;
    subscription.cancelAtPeriodEnd = flag(params.cancel_at_period_end) ?? subscription.cancelAtPeriodEnd;
    subscription.metadata = { ...subscription.metadata, ...stringMap(params.metadata) };
    if (invoiceNow) {
      const currency = nextItems[0]?.price.currency ?? "usd";
      subscription.latestInvoice = collect(subscription.customer, proration, currency, subscription.id).id;
    } else if (behavior !== "none" && proration !== 0) {
      pendingProrations.push({ subscription: subscription.id, amount: proration });
    }
    return subscriptionJson(
      subscription,
      list(params.expand).some((entry) => String(entry).endsWith("items.data.price.product")),
    );
  });
  route("DELETE", "/v1/subscriptions/([^/]+)", ({ params, id }) => {
    const subscription = find(subscriptions, "subscription", id);
    if (subscription.status === "canceled") {
      throw missing("subscription", id);
    }
    if (flag(params.prorate)) {
      pendingProrations.push({
        subscription: id,
        amount: -Math.round(totalOf(subscription.items) * remainingFraction(subscription)),
      });
    }
    if (flag(params.invoice_now)) {
      const pending = pendingProrations.filter((entry) => entry.subscription === id);
      const net = pending.reduce((sum, entry) => sum + entry.amount, 0);
      subscription.latestInvoice = collect(
        subscription.customer,
        Math.max(net, 0),
        subscription.items[0]?.price.currency ?? "usd",
        id,
      ).id;
      for (const entry of pending) {
        pendingProrations.splice(pendingProrations.indexOf(entry), 1);
      }
    }
    subscription.status = "canceled";
    subscription.canceledAt = seconds();
    return subscriptionJson(subscription);
  });

  route("POST", "/v1/billing_portal/configurations", ({ params }) => {
    const features = record(params.features);
    if (Object.keys(features).length === 0) {
      throw invalid("Missing required param: features.", "features", "parameter_missing");
    }
    const configuration = base("bpc", "billing_portal.configuration", {
      active: true,
      is_default: false,
      features,
      business_profile: record(params.business_profile),
      default_return_url: text(params.default_return_url) ?? null,
      metadata: stringMap(params.metadata),
      updated: seconds(),
    });
    portalConfigurations.set(String(configuration.id), configuration);
    return configuration;
  });
  route("GET", "/v1/billing_portal/configurations/([^/]+)", ({ id }) =>
    stored(portalConfigurations, "billing_portal.configuration", id),
  );
  route("POST", "/v1/billing_portal/sessions", ({ params }) => {
    const customer = required(text(params.customer), "customer");
    find(customers, "customer", customer);
    const configuration = text(params.configuration);
    if (!configuration) {
      throw invalid(
        "No configuration provided and your test mode default configuration has not been created.",
        "configuration",
        "parameter_missing",
      );
    }
    stored(portalConfigurations, "billing_portal.configuration", configuration);
    const portalSession = base("bps", "billing_portal.session", {
      customer,
      configuration,
      return_url: text(params.return_url) ?? null,
      locale: null,
      on_behalf_of: null,
    });
    portalSession.url = `https://billing.stripe.test/p/session/${portalSession.id}`;
    portalSessions.set(String(portalSession.id), portalSession);
    return portalSession;
  });

  route("POST", "/v1/refunds", ({ params }) => {
    const intentId = text(params.payment_intent);
    const chargeId = text(params.charge) ?? (intentId ? find(intents, "payment_intent", intentId).chargeId : null);
    if (!chargeId) {
      throw invalid("Provide either charge or payment_intent to create a refund.", "charge", "parameter_missing");
    }
    const charge = find(charges, "charge", chargeId);
    const unrefunded = charge.amount - charge.amountRefunded;
    if (unrefunded <= 0) {
      throw invalid(`Charge ${charge.id} has already been refunded.`, "charge", "charge_already_refunded");
    }
    const amount = integer(params.amount) ?? unrefunded;
    if (amount > unrefunded) {
      throw invalid(
        `Refund amount (${amount}) is greater than unrefunded amount on charge (${unrefunded}).`,
        "amount",
        "amount_too_large",
      );
    }
    charge.amountRefunded += amount;
    const refund = base("re", "refund", {
      amount,
      currency: charge.currency,
      charge: charge.id,
      payment_intent: charge.paymentIntentId,
      reason: text(params.reason) ?? null,
      status: "succeeded",
    });
    refunds.set(String(refund.id), refund);
    return refund;
  });

  route("GET", "/v1/invoices/([^/]+)", ({ id }) => invoiceJson(find(invoices, "invoice", id)));
  route("GET", "/v1/invoice_payments", ({ params }) => {
    const invoice = find(invoices, "invoice", required(text(params.invoice), "invoice"));
    const data = invoice.paymentIntentId
      ? [
          {
            id: stripeId("inpay"),
            object: "invoice_payment",
            invoice: invoice.id,
            status: invoice.status === "paid" ? "paid" : "open",
            payment: { type: "payment_intent", payment_intent: invoice.paymentIntentId },
          },
        ]
      : [];
    return page(data, "/v1/invoice_payments");
  });
  route("GET", "/v1/payment_intents/([^/]+)", ({ id }) => intentJson(find(intents, "payment_intent", id)));
  route("GET", "/v1/charges/([^/]+)", ({ id }) => chargeJson(find(charges, "charge", id)));

  const dispatch = (method: Method, path: string, params: FormParams, key?: string): unknown => {
    const matched = routes
      .map((entry) => ({ entry, match: entry.pattern.exec(path) }))
      .find((item) => item.entry.method === method && item.match);
    if (!matched?.match) {
      throw new StripeApiError(404, {
        type: "invalid_request_error",
        message: `Unrecognized request URL (${method}: ${path}).`,
      });
    }
    const id = decodeURIComponent(matched.match[1] ?? "");
    if (!key || method === "GET") {
      return matched.entry.handle({ params, id });
    }
    const fingerprint = JSON.stringify([method, path, params]);
    const previous = idempotent.get(key);
    if (previous && previous.fingerprint !== fingerprint) {
      throw new StripeApiError(400, {
        type: "idempotency_error",
        message: `Keys for idempotent requests can only be used with the same parameters they were first used with.`,
      });
    }
    if (previous) {
      return JSON.parse(previous.result);
    }
    const result = matched.entry.handle({ params, id });
    idempotent.set(key, { fingerprint, result: JSON.stringify(result) });
    return result;
  };

  const client: StripeClient = createStripeClient(async (method, path, params, key) =>
    dispatch(method, path, params, key),
  );

  const fetch: OutboundFetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET") as Method;
    const headers = new Headers(init?.headers);
    const body = method === "GET" ? url.search.slice(1) : String(init?.body ?? "");
    const recorded: Record<string, string> = {};
    headers.forEach((value, name) => {
      recorded[name] = value;
    });
    requests.push({ method, path: url.pathname, headers: recorded, body });
    try {
      if (url.origin !== STRIPE_API) {
        throw new StripeApiError(404, { type: "invalid_request_error", message: `Unknown host ${url.origin}` });
      }
      if (headers.get("authorization") !== `Bearer ${secretKey}`) {
        throw new StripeApiError(401, { type: "invalid_request_error", message: "Invalid API Key provided." });
      }
      return Response.json(
        dispatch(
          method,
          url.pathname,
          nestForm(new URLSearchParams(body)),
          headers.get("idempotency-key") ?? undefined,
        ),
      );
    } catch (error) {
      if (!(error instanceof StripeApiError)) {
        throw error;
      }
      return Response.json(
        {
          error: {
            type: error.type,
            code: error.code,
            message: error.message,
            decline_code: error.declineCode,
            param: error.param,
          },
        },
        { status: error.status },
      );
    }
  };

  const subscriptionOf = (subscriptionId: string) => find(subscriptions, "subscription", subscriptionId);

  const objectOf = (id: string): Json => {
    if (id.startsWith("sub_")) {
      return subscriptionJson(subscriptionOf(id));
    }
    if (id.startsWith("cs_")) {
      return sessionJson(find(sessions, "checkout.session", id));
    }
    if (id.startsWith("in_")) {
      return invoiceJson(find(invoices, "invoice", id));
    }
    if (id.startsWith("ch_")) {
      return chargeJson(find(charges, "charge", id));
    }
    if (id.startsWith("pi_")) {
      return intentJson(find(intents, "payment_intent", id));
    }
    throw missing("object", id);
  };

  return {
    client,
    fetch,
    secretKey,
    accountId,
    requests,
    objectOf,
    setCard(next: FakeCard) {
      card = next;
    },
    snapshot(): FakeStripeSnapshot {
      return structuredClone({
        secretKey,
        accountId,
        card,
        prorations: pendingProrations,
        maps: Object.fromEntries(Object.entries(stores).map(([name, map]) => [name, [...map]])),
      });
    },
    webhookSecret(endpointId: string) {
      return find(endpoints, "webhook_endpoint", endpointId).secret;
    },
    prorations(subscriptionId: string) {
      return pendingProrations.filter((entry) => entry.subscription === subscriptionId).map((entry) => entry.amount);
    },
    payCheckout(sessionId: string, outcome: "paid" | "requires_action" = "paid") {
      const session = find(sessions, "checkout.session", sessionId);
      if (session.status !== "open") {
        throw invalid(
          `This Checkout Session is no longer ${session.status === "complete" ? "open" : "available"}.`,
          undefined,
          "checkout_session_closed",
        );
      }
      if (outcome === "paid" && card === "declined") {
        throw declined();
      }
      const customerId = session.customer ?? String(base("cus", "customer").id);
      if (!customers.has(customerId)) {
        customers.set(customerId, {
          id: customerId,
          object: "customer",
          created: seconds(),
          livemode: false,
          metadata: {},
          balance: 0,
        });
      }
      session.customer = customerId;
      const start = seconds();
      const subscription: SubscriptionRecord = {
        id: stripeId("sub"),
        customer: customerId,
        status: outcome === "paid" ? "active" : "incomplete",
        cancelAtPeriodEnd: false,
        canceledAt: null,
        created: start,
        periodStart: start,
        periodEnd: start + PERIOD_SECONDS,
        items: session.lines.map((line) => ({ id: stripeId("si"), quantity: line.quantity, price: line.price })),
        latestInvoice: null,
        metadata: session.subscriptionMetadata,
      };
      const currency = subscription.items[0]?.price.currency ?? "usd";
      subscription.latestInvoice = collect(
        customerId,
        totalOf(subscription.items),
        currency,
        subscription.id,
        outcome === "paid" ? "charge" : "requires_action",
      ).id;
      subscriptions.set(subscription.id, subscription);
      session.subscriptionId = subscription.id;
      session.status = outcome === "paid" ? "complete" : "open";
      return subscription.id;
    },
    confirmPayment(subscriptionId: string) {
      const subscription = subscriptionOf(subscriptionId);
      const invoice = find(invoices, "invoice", subscription.latestInvoice ?? "");
      const intent = find(intents, "payment_intent", invoice.paymentIntentId ?? "");
      intent.status = "succeeded";
      intent.error = null;
      invoice.status = "paid";
      subscription.status = "active";
      const session = [...sessions.values()].find((entry) => entry.subscriptionId === subscriptionId);
      if (session) {
        session.status = "complete";
      }
    },
    renew(subscriptionId: string) {
      const subscription = subscriptionOf(subscriptionId);
      if (!["active", "past_due", "trialing"].includes(subscription.status)) {
        throw invalid(`Subscription ${subscriptionId} cannot renew while ${subscription.status}.`);
      }
      subscription.periodStart = subscription.periodEnd;
      subscription.periodEnd += PERIOD_SECONDS;
      const currency = subscription.items[0]?.price.currency ?? "usd";
      const invoice = collect(subscription.customer, totalOf(subscription.items), currency, subscription.id);
      subscription.latestInvoice = invoice.id;
      subscription.status = invoice.status === "paid" ? "active" : "past_due";
    },
    setMetadata(subscriptionId: string, metadata: Record<string, string>) {
      subscriptionOf(subscriptionId).metadata = metadata;
    },
    setStatus(subscriptionId: string, status: FakeSubscriptionStatus) {
      const subscription = subscriptionOf(subscriptionId);
      subscription.status = status;
      subscription.canceledAt = status === "canceled" ? seconds() : subscription.canceledAt;
    },
    signedEvent(type: string, object: Json, secret: string, at: Date = now()) {
      const timestamp = Math.floor(at.getTime() / 1000);
      const event = {
        id: stripeId("evt"),
        object: "event",
        api_version: STRIPE_VERSION,
        created: timestamp,
        type,
        livemode: false,
        pending_webhooks: 1,
        request: { id: null, idempotency_key: null },
        data: { object },
      };
      const payload = JSON.stringify(event);
      return {
        payload,
        header: `t=${timestamp},v1=${signWebhookPayload(secret, payload, timestamp)}`,
        event: event as StripeEventObject,
      };
    },
  };
}

export type FakeStripe = ReturnType<typeof createFakeStripe>;
