import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { OutboundFetch } from "../infra/outbound-http.ts";

export const STRIPE_VERSION = "2025-03-31.basil";
export const STRIPE_API = "https://api.stripe.com";
export const PLATFORM_STRIPE_API = STRIPE_API;
export const SIGNATURE_TOLERANCE_SECONDS = 300;
const STRIPE_TIMEOUT_MS = 30_000;

const id = z.string();
export const expandable = z
  .union([id, z.object({ id })])
  .transform((value) => (typeof value === "string" ? value : value.id));
const metadata = z.record(z.string(), z.string()).default({});

const StripeAccount = z.object({ id });
const StripeCustomer = z.object({ id, metadata });
const StripeProduct = z.object({ id, active: z.boolean() });

const StripeWebhookEndpoint = z.object({
  id,
  url: z.string(),
  status: z.enum(["enabled", "disabled"]),
  enabled_events: z.array(z.string()),
  secret: z.string().optional(),
});

const StripeDeleted = z.object({ id, deleted: z.literal(true) });

export const StripeCheckoutSession = z.object({
  id,
  url: z.string().nullable().default(null),
  status: z.enum(["open", "complete", "expired"]).nullable(),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  client_reference_id: z.string().nullable().default(null),
  customer: expandable.nullable().default(null),
  subscription: expandable.nullable().default(null),
});

export const StripeSubscription = z.object({
  id,
  status: z.string(),
  customer: expandable,
  cancel_at_period_end: z.boolean(),
  metadata,
  latest_invoice: expandable.nullable().default(null),
  items: z.object({
    data: z
      .array(
        z.object({
          id,
          quantity: z.number().int(),
          current_period_start: z.number().int().optional(),
          current_period_end: z.number().int(),
          price: z.object({
            id,
            product: expandable,
            unit_amount: z.number().int().nullable().default(null),
            recurring: z.object({ interval: z.string() }).nullable().default(null),
          }),
        }),
      )
      .min(1),
  }),
});

const StripeSubscriptionList = z.object({ data: z.array(StripeSubscription) });
const StripeCheckoutSessionList = z.object({ data: z.array(StripeCheckoutSession) });

const paymentError = z.object({
  type: z.string().optional(),
  code: z.string().optional(),
  decline_code: z.string().optional(),
  message: z.string().optional(),
});

export const StripeInvoice = z.object({
  id,
  status: z.enum(["draft", "open", "paid", "uncollectible", "void"]).nullable(),
  amount_due: z.number().int(),
  last_finalization_error: paymentError.nullable().default(null),
  parent: z
    .object({
      subscription_details: z
        .object({ subscription: expandable.nullable().default(null) })
        .nullable()
        .default(null),
    })
    .nullable()
    .default(null),
});

const StripeInvoicePayments = z.object({
  data: z.array(z.object({ payment: z.object({ payment_intent: expandable.nullable().default(null) }) })),
});

export const StripePaymentIntent = z.object({
  id,
  status: z.string(),
  last_payment_error: paymentError.nullable().default(null),
  latest_charge: expandable.nullable().default(null),
});

export const StripeCharge = z.object({
  id,
  amount: z.number().int(),
  amount_refunded: z.number().int(),
  payment_intent: expandable.nullable().default(null),
  customer: expandable.nullable().default(null),
});

const StripeRefund = z.object({
  id,
  status: z.string().nullable(),
  amount: z.number().int(),
  charge: expandable.nullable().default(null),
  payment_intent: expandable.nullable().default(null),
});

const StripePortalConfiguration = z.object({ id, active: z.boolean() });
const StripePortalSession = z.object({ id, url: z.string() });

export const StripeEvent = z.object({
  id: z.string().startsWith("evt_"),
  type: z.string(),
  created: z.number().int(),
  account: z.string().optional(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

const StripeErrorBody = z.object({
  error: z.object({
    type: z.string().optional(),
    code: z.string().optional(),
    message: z.string().optional(),
    decline_code: z.string().optional(),
    param: z.string().optional(),
  }),
});

type StripeCheckoutSessionObject = z.infer<typeof StripeCheckoutSession>;
export type StripeSubscriptionObject = z.infer<typeof StripeSubscription>;
type StripeInvoiceObject = z.infer<typeof StripeInvoice>;
type StripePaymentIntentObject = z.infer<typeof StripePaymentIntent>;
type StripeChargeObject = z.infer<typeof StripeCharge>;
type StripeRefundObject = z.infer<typeof StripeRefund>;
type StripeWebhookEndpointObject = z.infer<typeof StripeWebhookEndpoint>;
export type StripeEventObject = z.infer<typeof StripeEvent>;

export type FormValue = string | number | boolean | null | undefined | FormValue[] | { [key: string]: FormValue };
export type FormParams = { [key: string]: FormValue };

export class StripeApiError extends Error {
  readonly status: number;
  readonly type: string;
  readonly code: string | undefined;
  readonly declineCode: string | undefined;
  readonly param: string | undefined;

  constructor(
    status: number,
    details: {
      type?: string | undefined;
      code?: string | undefined;
      message: string;
      declineCode?: string | undefined;
      param?: string | undefined;
    },
  ) {
    super(details.message);
    this.status = status;
    this.type = details.type ?? "api_error";
    this.code = details.code;
    this.declineCode = details.declineCode;
    this.param = details.param;
  }
}

export type StripeSignatureFailure = "malformed_header" | "timestamp_out_of_tolerance" | "mismatch" | "malformed_event";

export class StripeSignatureError extends Error {
  readonly reason: StripeSignatureFailure;

  constructor(reason: StripeSignatureFailure) {
    super(`invalid Stripe signature: ${reason}`);
    this.reason = reason;
  }
}

export type StripeTransport = (
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: FormParams,
  idempotencyKey?: string,
) => Promise<unknown>;

export interface StripeClient {
  getAccount(): Promise<z.infer<typeof StripeAccount>>;
  createWebhookEndpoint(params: FormParams, idempotencyKey?: string): Promise<StripeWebhookEndpointObject>;
  getWebhookEndpoint(endpointId: string): Promise<StripeWebhookEndpointObject>;
  updateWebhookEndpoint(
    endpointId: string,
    params: FormParams,
    idempotencyKey?: string,
  ): Promise<StripeWebhookEndpointObject>;
  deleteWebhookEndpoint(endpointId: string): Promise<z.infer<typeof StripeDeleted>>;
  createCustomer(params: FormParams, idempotencyKey: string): Promise<z.infer<typeof StripeCustomer>>;
  getCustomer(customerId: string): Promise<z.infer<typeof StripeCustomer>>;
  createProduct(params: FormParams, idempotencyKey: string): Promise<z.infer<typeof StripeProduct>>;
  getProduct(productId: string): Promise<z.infer<typeof StripeProduct>>;
  createCheckoutSession(params: FormParams, idempotencyKey: string): Promise<StripeCheckoutSessionObject>;
  listOpenCheckoutSessions(customerId: string): Promise<StripeCheckoutSessionObject[]>;
  expireCheckoutSession(sessionId: string, idempotencyKey: string): Promise<StripeCheckoutSessionObject>;
  getSubscription(subscriptionId: string): Promise<StripeSubscriptionObject>;
  listSubscriptions(params: { customer: string; status?: string; limit?: number }): Promise<StripeSubscriptionObject[]>;
  updateSubscription(
    subscriptionId: string,
    params: FormParams,
    idempotencyKey: string,
  ): Promise<StripeSubscriptionObject>;
  cancelSubscription(
    subscriptionId: string,
    params: FormParams,
    idempotencyKey: string,
  ): Promise<StripeSubscriptionObject>;
  createBillingPortalConfiguration(
    params: FormParams,
    idempotencyKey?: string,
  ): Promise<z.infer<typeof StripePortalConfiguration>>;
  getBillingPortalConfiguration(configurationId: string): Promise<z.infer<typeof StripePortalConfiguration>>;
  createBillingPortalSession(params: FormParams): Promise<z.infer<typeof StripePortalSession>>;
  createRefund(params: FormParams, idempotencyKey: string): Promise<StripeRefundObject>;
  getInvoice(invoiceId: string): Promise<StripeInvoiceObject>;
  findInvoicePaymentIntent(invoiceId: string): Promise<string | null>;
  getPaymentIntent(paymentIntentId: string): Promise<StripePaymentIntentObject>;
  getCharge(chargeId: string): Promise<StripeChargeObject>;
}

const SUBSCRIPTION_EXPAND = ["items.data.price"];

export function encodeForm(params: FormParams, prefix = ""): string[] {
  return Object.entries(params).flatMap(([key, value]) => {
    const name = prefix ? `${prefix}[${encodeURIComponent(key)}]` : encodeURIComponent(key);
    if (value === undefined) {
      return [];
    }
    if (value === null) {
      return [`${name}=`];
    }
    if (Array.isArray(value)) {
      return value.flatMap((item, index) => {
        if (item !== null && typeof item === "object") {
          return encodeForm(item as FormParams, `${name}[${index}]`);
        }
        return [`${name}[]=${encodeURIComponent(String(item ?? ""))}`];
      });
    }
    if (typeof value === "object") {
      return encodeForm(value, name);
    }
    return [`${name}=${encodeURIComponent(String(value))}`];
  });
}

function createHttpTransport(secretKey: string, fetch: OutboundFetch, api = STRIPE_API): StripeTransport {
  return async (method, path, params, idempotencyKey) => {
    const form = encodeForm(params).join("&");
    const isRead = method === "GET";
    const response = await fetch(isRead && form ? `${api}${path}?${form}` : `${api}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secretKey}`,
        "stripe-version": STRIPE_VERSION,
        ...(isRead ? {} : { "content-type": "application/x-www-form-urlencoded" }),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: isRead ? undefined : form,
      timeoutMs: STRIPE_TIMEOUT_MS,
    }).catch((error: unknown) => {
      throw new StripeApiError(0, {
        type: "api_connection_error",
        message: error instanceof Error ? error.message : "Stripe could not be reached",
      });
    });
    const body: unknown = await response.json().catch(() => ({}));
    if (response.ok) {
      return body;
    }
    const parsed = StripeErrorBody.safeParse(body);
    const error = parsed.success ? parsed.data.error : {};
    throw new StripeApiError(response.status, {
      type: error.type,
      code: error.code,
      message: error.message ?? `Stripe answered ${response.status}`,
      declineCode: error.decline_code,
      param: error.param,
    });
  };
}

export function createStripeClient(transport: StripeTransport): StripeClient {
  const call = async <T extends z.ZodType>(
    schema: T,
    method: "GET" | "POST" | "DELETE",
    path: string,
    params: FormParams = {},
    idempotencyKey?: string,
  ): Promise<z.infer<T>> => schema.parse(await transport(method, path, params, idempotencyKey));
  const segment = encodeURIComponent;

  return {
    getAccount: () => call(StripeAccount, "GET", "/v1/account"),
    createWebhookEndpoint: (params, key) => call(StripeWebhookEndpoint, "POST", "/v1/webhook_endpoints", params, key),
    getWebhookEndpoint: (endpointId) =>
      call(StripeWebhookEndpoint, "GET", `/v1/webhook_endpoints/${segment(endpointId)}`),
    updateWebhookEndpoint: (endpointId, params, key) =>
      call(StripeWebhookEndpoint, "POST", `/v1/webhook_endpoints/${segment(endpointId)}`, params, key),
    deleteWebhookEndpoint: (endpointId) =>
      call(StripeDeleted, "DELETE", `/v1/webhook_endpoints/${segment(endpointId)}`),
    createCustomer: (params, key) => call(StripeCustomer, "POST", "/v1/customers", params, key),
    getCustomer: (customerId) => call(StripeCustomer, "GET", `/v1/customers/${segment(customerId)}`),
    createProduct: (params, key) => call(StripeProduct, "POST", "/v1/products", params, key),
    getProduct: (productId) => call(StripeProduct, "GET", `/v1/products/${segment(productId)}`),
    createCheckoutSession: (params, key) => call(StripeCheckoutSession, "POST", "/v1/checkout/sessions", params, key),
    listOpenCheckoutSessions: async (customerId) =>
      (
        await call(StripeCheckoutSessionList, "GET", "/v1/checkout/sessions", {
          customer: customerId,
          status: "open",
          limit: 10,
        })
      ).data,
    expireCheckoutSession: (sessionId, key) =>
      call(StripeCheckoutSession, "POST", `/v1/checkout/sessions/${segment(sessionId)}/expire`, {}, key),
    getSubscription: (subscriptionId) =>
      call(StripeSubscription, "GET", `/v1/subscriptions/${segment(subscriptionId)}`, { expand: SUBSCRIPTION_EXPAND }),
    listSubscriptions: async (params) =>
      (await call(StripeSubscriptionList, "GET", "/v1/subscriptions", { ...params, expand: ["data.items.data.price"] }))
        .data,
    updateSubscription: (subscriptionId, params, key) =>
      call(
        StripeSubscription,
        "POST",
        `/v1/subscriptions/${segment(subscriptionId)}`,
        { ...params, expand: SUBSCRIPTION_EXPAND },
        key,
      ),
    cancelSubscription: (subscriptionId, params, key) =>
      call(
        StripeSubscription,
        "DELETE",
        `/v1/subscriptions/${segment(subscriptionId)}`,
        { ...params, expand: SUBSCRIPTION_EXPAND },
        key,
      ),
    createBillingPortalConfiguration: (params, key) =>
      call(StripePortalConfiguration, "POST", "/v1/billing_portal/configurations", params, key),
    getBillingPortalConfiguration: (configurationId) =>
      call(StripePortalConfiguration, "GET", `/v1/billing_portal/configurations/${segment(configurationId)}`),
    createBillingPortalSession: (params) => call(StripePortalSession, "POST", "/v1/billing_portal/sessions", params),
    createRefund: (params, key) => call(StripeRefund, "POST", "/v1/refunds", params, key),
    getInvoice: (invoiceId) => call(StripeInvoice, "GET", `/v1/invoices/${segment(invoiceId)}`),
    findInvoicePaymentIntent: async (invoiceId) => {
      const page = await call(StripeInvoicePayments, "GET", "/v1/invoice_payments", { invoice: invoiceId, limit: 1 });
      return page.data[0]?.payment.payment_intent ?? null;
    },
    getPaymentIntent: (paymentIntentId) =>
      call(StripePaymentIntent, "GET", `/v1/payment_intents/${segment(paymentIntentId)}`),
    getCharge: (chargeId) => call(StripeCharge, "GET", `/v1/charges/${segment(chargeId)}`),
  };
}

export function createHttpStripe(secretKey: string, fetch: OutboundFetch, api = STRIPE_API): StripeClient {
  return createStripeClient(createHttpTransport(secretKey, fetch, api));
}

export function signWebhookPayload(secret: string, payload: string, timestamp: number): string {
  return createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
}

export function verifyWebhookSignature(
  payload: string,
  header: string | undefined,
  secrets: readonly string[],
  now: Date,
): StripeEventObject {
  const pairs = (header ?? "").split(",").map((part) => {
    const separator = part.indexOf("=");
    return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()] as const;
  });
  const timestamp = Number(pairs.find(([key]) => key === "t")?.[1]);
  const signatures = pairs.filter(([key, value]) => key === "v1" && value !== "").map(([, value]) => value);
  if (!Number.isInteger(timestamp) || signatures.length === 0) {
    throw new StripeSignatureError("malformed_header");
  }
  if (Math.abs(now.getTime() / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    throw new StripeSignatureError("timestamp_out_of_tolerance");
  }
  const received = signatures.map((signature) => Buffer.from(signature, "hex"));
  const matches = secrets.some((secret) => {
    const expected = Buffer.from(signWebhookPayload(secret, payload, timestamp), "hex");
    return received.some((candidate) => candidate.length === expected.length && timingSafeEqual(candidate, expected));
  });
  if (!matches) {
    throw new StripeSignatureError("mismatch");
  }
  let json: unknown = null;
  try {
    json = JSON.parse(payload);
  } catch {
    json = null;
  }
  const event = StripeEvent.safeParse(json);
  if (!event.success) {
    throw new StripeSignatureError("malformed_event");
  }
  return event.data;
}
