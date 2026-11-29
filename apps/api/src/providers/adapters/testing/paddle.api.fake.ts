import type { OutboundFetch, OutboundHttp } from "../../../infra/outbound-http.ts";
import { PADDLE_LIVE_API, PADDLE_SANDBOX_API } from "../paddle.ts";
import {
  addCycle,
  type PaddleCycle,
  type PaddleEntity,
  type PaddleEvent,
  paddleAdjustment,
  paddleCustomer,
  paddleEvent,
  paddlePrice,
  paddleProduct,
  paddleSubscription,
  paddleTransaction,
  type SubscriptionValues,
  type TransactionValues,
} from "./paddle.fixtures.ts";

type Environment = "sandbox" | "production";

interface FakeKey {
  environment: Environment;
  accountName: string;
  permissions: string[];
}

export interface FakeRequest {
  method: string;
  url: URL;
  body: unknown;
}

export const PADDLE_PERMISSIONS = [
  "transaction.read",
  "subscription.write",
  "customer.read",
  "adjustment.read",
  "price.read",
  "product.read",
  "notification.read",
  "notification_setting.write",
  "customer_portal_session.write",
];

const MAX_PER_PAGE: Record<string, number> = { transactions: 30, events: 200, prices: 200 };
const ID_LENGTH = 26;
const ENVIRONMENTS: Record<string, Environment> = { [PADDLE_SANDBOX_API]: "sandbox", [PADDLE_LIVE_API]: "production" };

function json(status: number, body: unknown): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function failure(status: number, code: string, detail: string): Response {
  return json(status, {
    error: {
      type: "request_error",
      code,
      detail,
      documentation_url: `https://developer.paddle.com/errors/shared/${code}`,
    },
    meta: { request_id: "00000000-0000-4000-8000-000000000000" },
  });
}

const found = (data: unknown) => json(200, { data, meta: { request_id: "00000000-0000-4000-8000-000000000001" } });

export interface PurchaseOptions {
  price: PaddleEntity;
  email: string;
  name?: string | null;
  quantity?: number;
  customData?: PaddleEntity | null;
  at: Date;
  trial?: boolean;
}

export class PaddlePurchaseHandle {
  readonly api: PaddleApiFake;
  readonly transactionId: string;
  readonly subscriptionId: string | null;
  readonly events: PaddleEvent[];

  constructor(api: PaddleApiFake, transactionId: string, subscriptionId: string | null, events: PaddleEvent[]) {
    this.api = api;
    this.transactionId = transactionId;
    this.subscriptionId = subscriptionId;
    this.events = events;
  }

  get purchaseRef(): string {
    return this.subscriptionId ?? this.transactionId;
  }

  get transaction(): PaddleEntity {
    return this.api.entity("transactions", this.transactionId);
  }

  get subscription(): PaddleEntity {
    return this.api.entity("subscriptions", this.subscriptionId ?? "");
  }

  periodEnd(): Date {
    const period = this.subscription.current_billing_period as { ends_at: string };
    return new Date(period.ends_at);
  }

  renew(at: Date): PaddleEvent[] {
    const subscription = this.subscription;
    const values = this.api.subscriptionValues(subscription.id as string);
    const period = values.period as { startsAt: Date; endsAt: Date };
    const next = {
      startsAt: period.endsAt,
      endsAt: addCycle(period.endsAt, values.price.billing_cycle as PaddleCycle),
    };
    const transaction = this.api.addTransaction({
      ...this.api.transactionValues(this.transactionId),
      id: this.api.id("txn"),
      origin: "subscription_recurring",
      customData: null,
      period: next,
      invoiceId: this.api.id("inv"),
      at,
    });
    this.api.putSubscription({
      ...values,
      status: "active",
      period: next,
      transactionId: transaction.id as string,
      at,
    });
    return [
      this.api.emit("transaction.completed", transaction, at),
      this.api.emit("subscription.updated", this.subscription, at),
    ];
  }

  changeSubscription(patch: Partial<SubscriptionValues>, type: string, at: Date): PaddleEvent {
    const values = this.api.subscriptionValues(this.subscriptionId ?? "");
    this.api.putSubscription({ ...values, ...patch, at });
    return this.api.emit(type, this.subscription, at);
  }

  adjust(action: "refund" | "chargeback", amount: number | null, at: Date, transactionId = this.transactionId) {
    const transaction = this.api.entity("transactions", transactionId);
    const total = Number((transaction.details as { totals: { grand_total: string } }).totals.grand_total);
    const adjustment = paddleAdjustment({
      id: this.api.id("adj"),
      action,
      status: action === "refund" ? "pending_approval" : "approved",
      transaction,
      amount: amount ?? total,
      at,
    });
    this.api.adjustments.push(adjustment);
    return { adjustment, event: this.api.emit("adjustment.created", adjustment, at) };
  }

  approve(adjustment: PaddleEntity, at: Date): PaddleEvent {
    adjustment.status = "approved";
    adjustment.updated_at = at.toISOString();
    return this.api.emit("adjustment.updated", adjustment, at);
  }
}

export class PaddleApiFake {
  readonly requests: FakeRequest[] = [];
  readonly keys = new Map<string, FakeKey>();
  readonly tables: Record<string, Map<string, PaddleEntity>> = {
    transactions: new Map(),
    subscriptions: new Map(),
    customers: new Map(),
    prices: new Map(),
    products: new Map(),
    "notification-settings": new Map(),
  };
  readonly adjustments: PaddleEntity[] = [];
  readonly events: PaddleEvent[] = [];
  readonly hidden = new Set<string>();
  readonly canceled: { id: string; body: unknown }[] = [];
  readonly portalSessions: { customerId: string; body: unknown }[] = [];
  unavailable = false;
  private sequence = 0;
  private readonly transactionInputs = new Map<string, TransactionValues>();
  private readonly subscriptionInputs = new Map<string, SubscriptionValues>();

  readonly outbound: OutboundHttp = {
    network: {
      resolve: async () => ["203.0.113.10"],
      isAllowed: () => true,
      connectTo: (host, port) => ({ host, port }),
      plainHttpAllowlist: new Set(),
      limits: async () => ({ timeoutMs: 1_000, maxBytes: 1_048_576, maxRedirects: 0 }),
    },
    fetch: (input, init) => this.handle(input, init),
    allowsPlainHttp: () => false,
    checkTarget: async () => undefined,
  };

  id(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_01kdx${this.sequence.toString(36).padStart(ID_LENGTH - 5, "0")}`;
  }

  key(environment: Environment, options: Partial<Omit<FakeKey, "environment">> = {}): string {
    const prefix = environment === "sandbox" ? "pdl_sdbx_apikey_" : "pdl_live_apikey_";
    const key = `${prefix}${this.id("k").slice(2).padEnd(ID_LENGTH, "0")}_marquekeyFakeKey${String(this.sequence).padStart(6, "0")}_AQO`;
    this.keys.set(key, { environment, accountName: "Acme Paddle", permissions: PADDLE_PERMISSIONS, ...options });
    return key;
  }

  entity(table: string, id: string): PaddleEntity {
    const row = this.tables[table]?.get(id);
    if (!row) {
      throw new Error(`no ${table} ${id}`);
    }
    return row;
  }

  price(values: { name: string; amount: number; cycle: PaddleCycle | null; trial?: PaddleCycle }, at: Date) {
    const product = paddleProduct(this.id("pro"), `Product ${this.sequence}`, at);
    this.tables.products?.set(product.id as string, product);
    const price = paddlePrice(
      { id: this.id("pri"), productId: product.id as string, name: values.name, amount: values.amount },
      values.cycle,
      at,
      values.trial ?? null,
    );
    this.tables.prices?.set(price.id as string, price);
    return price;
  }

  emit(type: string, data: PaddleEntity, at: Date): PaddleEvent {
    const event = paddleEvent(this.id("evt"), this.id("ntf"), type, data, at);
    this.events.push(event);
    return event;
  }

  transactionValues(id: string): TransactionValues {
    const values = this.transactionInputs.get(id);
    if (!values) {
      throw new Error(`no transaction ${id}`);
    }
    return values;
  }

  subscriptionValues(id: string): SubscriptionValues {
    const values = this.subscriptionInputs.get(id);
    if (!values) {
      throw new Error(`no subscription ${id}`);
    }
    return values;
  }

  addTransaction(values: TransactionValues): PaddleEntity {
    this.transactionInputs.set(values.id, values);
    const transaction = paddleTransaction(values);
    this.tables.transactions?.set(values.id, transaction);
    return transaction;
  }

  putSubscription(values: SubscriptionValues): PaddleEntity {
    this.subscriptionInputs.set(values.id, values);
    const subscription = paddleSubscription(values);
    this.tables.subscriptions?.set(values.id, subscription);
    return subscription;
  }

  private customerFor(email: string, name: string | null, at: Date): PaddleEntity {
    const existing = [...(this.tables.customers?.values() ?? [])].find((customer) => customer.email === email);
    if (existing) {
      return existing;
    }
    const customer = paddleCustomer(this.id("ctm"), email, name, at);
    this.tables.customers?.set(customer.id as string, customer);
    return customer;
  }

  checkout(options: PurchaseOptions): PaddlePurchaseHandle {
    const { price, at } = options;
    const product = this.entity("products", price.product_id as string);
    const customer = this.customerFor(options.email, options.name ?? null, at);
    const cycle = price.billing_cycle as PaddleCycle | null;
    const trial = options.trial ? (price.trial_period as PaddleCycle | null) : null;
    const subscriptionId = cycle ? this.id("sub") : null;
    const period = cycle ? { startsAt: at, endsAt: addCycle(at, trial ?? cycle) } : null;
    const values: TransactionValues = {
      id: this.id("txn"),
      status: "paid",
      origin: "web",
      customerId: customer.id as string,
      addressId: this.id("add"),
      subscriptionId: null,
      invoiceId: null,
      price,
      product,
      quantity: options.quantity ?? 1,
      unitAmount: trial ? 0 : Number((price.unit_price as { amount: string }).amount),
      customData: options.customData ?? null,
      period,
      at,
    };
    const events = [
      this.emit("customer.created", customer, at),
      this.emit("transaction.paid", this.addTransaction(values), at),
    ];
    if (subscriptionId && period) {
      const subscription = this.putSubscription({
        id: subscriptionId,
        status: trial ? "trialing" : "active",
        customerId: customer.id as string,
        addressId: values.addressId as string,
        transactionId: values.id,
        price,
        product,
        quantity: values.quantity,
        customData: options.customData ?? null,
        startedAt: at,
        firstBilledAt: trial ? null : at,
        period,
        scheduledChange: null,
        canceledAt: null,
        at,
      });
      events.push(this.emit("subscription.created", subscription, at));
    }
    const completed = this.addTransaction({
      ...values,
      status: "completed",
      subscriptionId,
      invoiceId: this.id("inv"),
    });
    events.push(this.emit("transaction.completed", completed, at));
    return new PaddlePurchaseHandle(this, values.id, subscriptionId, events);
  }

  private async handle(input: string | URL, init: Parameters<OutboundFetch>[1]): Promise<Response> {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    this.requests.push({ method, url, body });
    const headers = new Headers(init?.headers);
    const environment = ENVIRONMENTS[url.origin];
    if (!environment) {
      throw new Error(`the fake of Paddle got a request outside its API: ${url.origin}`);
    }
    if (this.unavailable) {
      return failure(500, "internal_error", "Paddle is not available");
    }
    if (headers.get("paddle-version") !== "1") {
      return failure(400, "invalid_field", "Paddle-Version must be 1");
    }
    const key = this.keys.get(headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
    if (!key || key.environment !== environment) {
      return failure(403, "forbidden", "You aren't permitted to perform this request.");
    }
    return this.route(method, url, body, key, environment);
  }

  private route(method: string, url: URL, body: unknown, key: FakeKey, environment: Environment): Response {
    const [collection, id, action] = url.pathname.split("/").filter(Boolean);
    if (!collection) {
      return found({
        api: {
          name: "Paddle API",
          version: "1",
          environment,
          documentation_url: "https://developer.paddle.com/api-reference/overview",
        },
        caller: {
          auth_type: "api_key",
          account: { id: "slr_01kdxaccount000000000000000", name: key.accountName },
          permissions: key.permissions,
        },
      });
    }
    if (method === "POST" && collection === "notification-settings") {
      const created = {
        ...(body as PaddleEntity),
        id: this.id("ntfset"),
        active: true,
        endpoint_secret_key: `pdl_ntfset_${this.id("x").slice(2)}_marquekeyFakeEndpointSecret000000`,
      };
      this.tables["notification-settings"]?.set(created.id, created);
      return json(201, { data: created, meta: {} });
    }
    if (method === "DELETE" && collection === "notification-settings" && id) {
      return this.tables["notification-settings"]?.delete(id)
        ? json(204, null)
        : failure(404, "not_found", `Entity ${id} not found`);
    }
    if (method === "POST" && collection === "subscriptions" && id && action === "cancel") {
      this.canceled.push({ id, body });
      return found(this.tables.subscriptions?.get(id));
    }
    if (method === "POST" && collection === "customers" && id && action === "portal-sessions") {
      this.portalSessions.push({ customerId: id, body });
      const ids = (body as { subscription_ids?: string[] }).subscription_ids ?? [];
      const portal = `https://customer-portal.paddle.com/cpl_01kdxportal0000000000000000`;
      return json(201, {
        data: {
          id: this.id("cpls"),
          customer_id: id,
          urls: {
            general: { overview: `${portal}?action=overview&token=pga_fake` },
            subscriptions: ids.map((subscription) => ({
              id: subscription,
              cancel_subscription: `${portal}?action=cancel_subscription&subscription_id=${subscription}&token=pga_fake`,
              update_subscription_payment_method: `${portal}?action=update_subscription_payment_method&subscription_id=${subscription}&token=pga_fake`,
              view_subscription: `${portal}?action=view_subscription&subscription_id=${subscription}&token=pga_fake`,
            })),
          },
          created_at: new Date(0).toISOString(),
        },
        meta: {},
      });
    }
    if (method !== "GET") {
      return failure(404, "not_found", "No route");
    }
    if (id) {
      const row = this.tables[collection]?.get(id);
      if (!row || this.hidden.has(id)) {
        return failure(404, "not_found", `Entity ${id} not found`);
      }
      return found(collection === "transactions" ? this.withIncludes(row, url) : row);
    }
    return this.list(collection, url);
  }

  private withIncludes(transaction: PaddleEntity, url: URL): PaddleEntity {
    if (!url.searchParams.get("include")?.split(",").includes("adjustments")) {
      return transaction;
    }
    const adjustments = this.adjustments.filter((adjustment) => adjustment.transaction_id === transaction.id);
    return adjustments.length > 0 ? { ...transaction, adjustments } : transaction;
  }

  private rowsOf(collection: string, url: URL): PaddleEntity[] {
    const params = url.searchParams;
    if (collection === "events") {
      const from = params.get("from");
      const types = params.get("event_type")?.split(",");
      return this.events
        .filter((event) => !from || new Date(event.occurred_at) >= new Date(from))
        .filter((event) => !types || types.includes(event.event_type))
        .map((event) => ({ ...event, id: event.event_id }));
    }
    const statuses = params.get("status")?.split(",");
    const subscriptions = params.get("subscription_id")?.split(",");
    return [...(this.tables[collection]?.values() ?? [])]
      .filter((row) => !this.hidden.has(row.id as string))
      .filter((row) => !statuses || statuses.includes(row.status as string))
      .filter((row) => !subscriptions || subscriptions.includes(row.subscription_id as string))
      .map((row) => {
        if (collection === "transactions") {
          return this.withIncludes(row, url);
        }
        if (collection === "prices" && params.get("include") === "product") {
          return { ...row, product: this.tables.products?.get(row.product_id as string) };
        }
        return row;
      });
  }

  private list(collection: string, url: URL): Response {
    const rows = this.rowsOf(collection, url).sort((a, b) => String(b.id).localeCompare(String(a.id)));
    const perPage = Math.min(Number(url.searchParams.get("per_page") ?? 50), MAX_PER_PAGE[collection] ?? 200);
    const after = url.searchParams.get("after");
    const start = after ? rows.findIndex((row) => row.id === after) + 1 : 0;
    const page = rows.slice(start, start + perPage);
    const next = new URL(url);
    next.searchParams.set("after", String(page.at(-1)?.id ?? after ?? ""));
    const data = collection === "events" ? page.map(({ id: _id, ...event }) => event) : page;
    return json(200, {
      data,
      meta: {
        request_id: "00000000-0000-4000-8000-000000000002",
        pagination: {
          per_page: perPage,
          next: next.toString(),
          has_more: start + perPage < rows.length,
          estimated_total: rows.length,
        },
      },
    });
  }
}
