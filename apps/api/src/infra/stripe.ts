import { createHmac } from "node:crypto";
import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { timingSafeEqual } from "./encoding.ts";
import { AppError } from "./errors.ts";
import type { OutboundHttp } from "./outbound-http.ts";

export const STRIPE_API_VERSION = "2025-03-31.basil";
const SIGNATURE_TOLERANCE_SECONDS = 300;
export const METER_PRODUCT_KIND = "meter";
export const USAGE_PERIOD_METADATA = "marquekey_usage_period";
export const USAGE_KIND_METADATA = "marquekey_usage_kind";
export const USAGE_UNITS_METADATA = "marquekey_usage_units";
export const USAGE_CREDITED_METADATA = "marquekey_usage_credited";

export type FormValue = string | number | boolean | null | undefined | FormValue[] | { [key: string]: FormValue };
export type FormParams = Record<string, FormValue>;

export function encodeForm(params: FormParams, prefix = ""): string[] {
  return Object.entries(params).flatMap(([key, value]) => {
    const name = prefix ? `${prefix}[${key}]` : key;
    if (value === undefined) {
      return [];
    }
    if (value === null) {
      return [`${encodeURIComponent(name)}=`];
    }
    if (Array.isArray(value)) {
      return value.flatMap((item, index) =>
        typeof item === "object" && item !== null
          ? encodeForm(item as FormParams, `${name}[${index}]`)
          : [`${encodeURIComponent(`${name}[${index}]`)}=${encodeURIComponent(String(item))}`],
      );
    }
    if (typeof value === "object") {
      return encodeForm(value, name);
    }
    return [`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`];
  });
}

export class StripeApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface StripeBases {
  api: string;
  connect: string;
}

export const STRIPE_BASES: StripeBases = { api: "https://api.stripe.com", connect: "https://connect.stripe.com" };

export interface StripeAuth {
  secretKey: string;
  account?: string | undefined;
}

export interface StripeClient {
  retrieveAccount(): Promise<{ id: string }>;
  probe(method: "GET" | "POST", path: string, params: FormParams): Promise<number>;
  createWebhookEndpoint(params: FormParams, idempotencyKey: string): Promise<{ id: string; secret: string }>;
  deleteWebhookEndpoint(id: string): Promise<void>;
  createBillingPortalConfiguration(params: FormParams, idempotencyKey: string): Promise<{ id: string }>;
  updateSubscription(id: string, params: FormParams, idempotencyKey: string): Promise<void>;
  cancelSubscription(id: string, idempotencyKey: string): Promise<void>;
  createCustomer(params: FormParams, idempotencyKey: string): Promise<{ id: string }>;
  createCheckoutSession(params: FormParams, idempotencyKey: string): Promise<StripeCheckoutSession>;
  retrieveCheckoutSession(id: string): Promise<StripeSession>;
  expireCheckoutSession(id: string, idempotencyKey: string): Promise<void>;
  createRefund(params: FormParams, idempotencyKey: string): Promise<{ id: string }>;
  retrieveSubscription(id: string): Promise<StripeSubscription>;
  listPaidInvoices(subscriptionId: string): Promise<StripeInvoice[]>;
  listSubscriptionInvoices(subscriptionId: string, createdFrom: number): Promise<StripeInvoice[]>;
  listInvoiceLines(invoiceId: string): Promise<StripeInvoiceLine[]>;
  retrieveInvoice(id: string): Promise<StripeInvoice>;
  retrieveCharge(id: string): Promise<StripeCharge>;
  retrieveDispute(id: string): Promise<StripeDispute>;
  retrievePaymentIntent(id: string): Promise<StripePaymentIntent>;
  invoiceOfPaymentIntent(paymentIntentId: string): Promise<string | null>;
  paymentIntentOfInvoice(invoiceId: string): Promise<string | null>;
  createProduct(params: FormParams, idempotencyKey: string): Promise<{ id: string }>;
  previewInvoice(params: FormParams): Promise<StripeInvoicePreview>;
  createBillingPortalSession(params: FormParams): Promise<{ url: string }>;
  listCustomerInvoices(customer: string, limit: number): Promise<StripeCustomerInvoice[]>;
  createSubscriptionItem(params: FormParams, idempotencyKey: string): Promise<{ id: string }>;
  updateSubscriptionItem(id: string, params: FormParams, idempotencyKey: string): Promise<{ id: string }>;
  deleteSubscriptionItem(id: string, params: FormParams, idempotencyKey: string): Promise<void>;
  createInvoice(params: FormParams, idempotencyKey: string): Promise<StripeInvoice>;
  createInvoiceItem(params: FormParams, idempotencyKey: string): Promise<{ id: string }>;
  updateInvoiceItem(id: string, params: FormParams, idempotencyKey: string): Promise<{ id: string }>;
  updateInvoice(id: string, params: FormParams, idempotencyKey: string): Promise<StripeInvoice>;
  finalizeInvoice(id: string, idempotencyKey: string): Promise<StripeInvoice>;
  voidInvoice(id: string, idempotencyKey: string): Promise<StripeInvoice>;
  searchInvoices(query: string): Promise<StripeInvoice[]>;
  listCreditNotes(invoiceId: string): Promise<StripeCreditNote[]>;
  createCreditNote(params: FormParams, idempotencyKey: string): Promise<StripeCreditNote>;
}

export const StripeInvoicePreview = z.object({ amount_due: z.number().int(), currency: z.string() });

export type StripeInvoicePreview = z.infer<typeof StripeInvoicePreview>;

export const StripeCustomerInvoice = z.object({
  id: z.string(),
  number: z.string().nullable().default(null),
  status: z.enum(["draft", "open", "paid", "uncollectible", "void"]).nullable(),
  amount_due: z.number().int(),
  amount_paid: z.number().int(),
  currency: z.string(),
  created: z.number().int(),
  hosted_invoice_url: z.string().nullable().default(null),
  invoice_pdf: z.string().nullable().default(null),
});

export type StripeCustomerInvoice = z.infer<typeof StripeCustomerInvoice>;

export const StripeCheckoutSession = z.object({
  id: z.string(),
  url: z.string().url(),
  expires_at: z.number().int(),
});

export type StripeCheckoutSession = z.infer<typeof StripeCheckoutSession>;

const metadata = z
  .record(z.string(), z.string())
  .nullable()
  .transform((value) => value ?? {});
const expandable = z
  .union([z.string(), z.object({ id: z.string() })])
  .transform((value) => (typeof value === "string" ? value : value.id));

export const StripeSession = z.object({
  id: z.string(),
  mode: z.enum(["payment", "subscription", "setup"]),
  status: z.enum(["open", "complete", "expired"]).nullable(),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  amount_subtotal: z.number().int().nullable(),
  currency: z.string().nullable(),
  customer: expandable.nullable(),
  client_reference_id: z.string().nullable(),
  metadata,
  subscription: expandable.nullable().default(null),
  payment_intent: expandable.nullable().default(null),
  invoice: expandable.nullable().default(null),
});

export type StripeSession = z.infer<typeof StripeSession>;

export const STRIPE_SUBSCRIPTION_STATUSES = [
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
  "paused",
] as const;

export const StripeSubscription = z.object({
  id: z.string(),
  status: z.enum(STRIPE_SUBSCRIPTION_STATUSES),
  customer: expandable,
  cancel_at_period_end: z.boolean(),
  metadata,
  default_payment_method: expandable.nullable().default(null),
  ended_at: z.number().int().nullable().optional(),
  cancellation_details: z.object({ reason: z.string().nullable().optional() }).nullable().optional(),
  items: z.object({
    data: z
      .array(
        z.object({
          id: z.string(),
          quantity: z.number().int().default(1),
          current_period_start: z.number().int(),
          current_period_end: z.number().int(),
          metadata,
          price: z.object({
            currency: z.string().optional(),
            unit_amount: z.number().int().nullable(),
            recurring: z.object({ interval: z.string(), interval_count: z.number().int() }).nullable().optional(),
            product: z
              .union([z.string(), z.object({ id: z.string(), metadata })])
              .transform((value) => (typeof value === "string" ? { id: value, metadata: {} } : value)),
          }),
        }),
      )
      .min(1),
  }),
});

export type StripeSubscription = z.infer<typeof StripeSubscription>;

export const StripeInvoiceLine = z.object({
  id: z.string().optional(),
  amount: z.number().int().optional(),
  quantity: z.number().int().nullable().optional(),
  metadata: metadata.optional(),
  period: z.object({ start: z.number().int(), end: z.number().int() }),
  parent: z
    .object({
      subscription_item_details: z.object({ subscription_item: z.string().nullable() }).nullable().optional(),
      invoice_item_details: z.object({ invoice_item: z.string().nullable() }).nullable().optional(),
    })
    .nullable()
    .optional(),
});

export type StripeInvoiceLine = z.infer<typeof StripeInvoiceLine>;

export const StripeInvoice = z.object({
  id: z.string(),
  status: z.enum(["draft", "open", "paid", "uncollectible", "void"]).nullable(),
  metadata,
  customer: expandable.nullable().optional(),
  billing_reason: z.string().nullable().optional(),
  amount_due: z.number().int(),
  amount_remaining: z.number().int().optional(),
  last_finalization_error: z.object({ message: z.string().optional() }).nullable().default(null),
  parent: z
    .object({ subscription_details: z.object({ subscription: expandable }).nullable().default(null) })
    .nullable()
    .default(null),
  lines: z.object({ data: z.array(StripeInvoiceLine), has_more: z.boolean().optional() }),
});

export type StripeInvoice = z.infer<typeof StripeInvoice>;

export const StripeCreditNote = z.object({
  id: z.string(),
  status: z.enum(["issued", "void"]),
  amount: z.number().int(),
  lines: z
    .object({
      data: z.array(z.object({ invoice_line_item: z.string().nullable().optional(), amount: z.number().int() })),
    })
    .default({ data: [] }),
  metadata,
});

export type StripeCreditNote = z.infer<typeof StripeCreditNote>;

export async function withAllLines(client: StripeClient, invoice: StripeInvoice): Promise<StripeInvoice> {
  if (invoice.lines.has_more !== true) {
    return invoice;
  }
  return { ...invoice, lines: { data: await client.listInvoiceLines(invoice.id), has_more: false } };
}

export function itemLineQuantity(invoices: readonly StripeInvoice[], itemId: string, start?: number): number {
  const line = invoices
    .flatMap((invoice) => invoice.lines.data)
    .find(
      (entry) =>
        entry.parent?.subscription_item_details?.subscription_item === itemId &&
        (start === undefined || entry.period.start === start),
    );
  return line?.quantity ?? 0;
}

export const StripeCharge = z.object({
  id: z.string(),
  amount: z.number().int(),
  amount_refunded: z.number().int(),
  refunded: z.boolean(),
  disputed: z.boolean().default(false),
  payment_intent: expandable.nullable(),
});

export type StripeCharge = z.infer<typeof StripeCharge>;

export const StripeDispute = z.object({
  id: z.string(),
  charge: expandable,
  status: z.string(),
  reason: z.string().nullable().default(null),
});

export type StripeDispute = z.infer<typeof StripeDispute>;

export const StripePaymentIntent = z.object({
  id: z.string(),
  metadata,
  latest_charge: expandable.nullable().default(null),
});

export type StripePaymentIntent = z.infer<typeof StripePaymentIntent>;

const InvoicePayments = z.object({
  data: z.array(
    z.object({
      invoice: expandable,
      payment: z.object({ payment_intent: expandable.nullable().default(null) }).default({ payment_intent: null }),
    }),
  ),
});

export interface StripeGateway {
  client(auth: StripeAuth): StripeClient;
  exchangeOAuthCode(platformKey: string, code: string): Promise<{ accountId: string; livemode: boolean }>;
  deauthorize(platformKey: string, clientId: string, accountId: string): Promise<void>;
}

const StripeErrorBody = z.object({
  error: z
    .union([
      z.object({ message: z.string().optional(), code: z.string().optional() }),
      z.string().transform((code) => ({ code, message: code })),
    ])
    .optional(),
  error_description: z.string().optional(),
});

interface StripeRequest {
  method: "GET" | "POST" | "DELETE";
  url: string;
  auth: StripeAuth;
  params?: FormParams;
  idempotencyKey?: string;
}

async function send(outbound: OutboundHttp, request: StripeRequest): Promise<{ status: number; body: unknown }> {
  const form = encodeForm(request.params ?? {}).join("&");
  const hasQuery = request.method !== "POST" && form !== "";
  const response = await outbound
    .fetch(hasQuery ? `${request.url}?${form}` : request.url, {
      method: request.method,
      headers: {
        authorization: `Bearer ${request.auth.secretKey}`,
        "stripe-version": STRIPE_API_VERSION,
        ...(request.method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...(request.auth.account ? { "stripe-account": request.auth.account } : {}),
        ...(request.idempotencyKey ? { "idempotency-key": request.idempotencyKey } : {}),
      },
      body: request.method === "POST" ? form : undefined,
      redirect: "manual",
    })
    .catch((error: unknown) => {
      throw new StripeApiError(0, error instanceof Error ? error.message : "Stripe is unreachable");
    });
  const body: unknown = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

async function call<T extends z.ZodType>(outbound: OutboundHttp, schema: T, request: StripeRequest) {
  const { status, body } = await send(outbound, request);
  if (status >= 400) {
    const parsed = StripeErrorBody.safeParse(body);
    const error = parsed.success ? parsed.data.error : undefined;
    const message = (parsed.success ? parsed.data.error_description : undefined) ?? error?.message;
    throw new StripeApiError(status, message ?? `Stripe answered ${status}`, error?.code);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new StripeApiError(502, "Stripe answered an unexpected body");
  }
  return parsed.data as z.infer<T>;
}

const Identified = z.object({ id: z.string() });

const InvoicePage = z.object({ data: z.array(StripeInvoice), has_more: z.boolean().default(false) });

async function allInvoices(
  outbound: OutboundHttp,
  api: string,
  auth: StripeAuth,
  filter: FormParams,
): Promise<StripeInvoice[]> {
  const invoices: StripeInvoice[] = [];
  for (;;) {
    const last = invoices.at(-1)?.id;
    const page = await call(outbound, InvoicePage, {
      method: "GET",
      url: `${api}/v1/invoices`,
      auth,
      params: { ...filter, limit: 100, ...(last === undefined ? {} : { starting_after: last }) },
    });
    invoices.push(...page.data);
    if (!page.has_more || page.data.length === 0) {
      return Promise.all(invoices.map(async (invoice) => withLines(outbound, api, auth, invoice)));
    }
  }
}

async function allLines(
  outbound: OutboundHttp,
  api: string,
  auth: StripeAuth,
  invoiceId: string,
): Promise<StripeInvoiceLine[]> {
  const lines: StripeInvoiceLine[] = [];
  for (;;) {
    const last = lines.at(-1)?.id;
    const page = await call(outbound, z.object({ data: z.array(StripeInvoiceLine), has_more: z.boolean() }), {
      method: "GET",
      url: `${api}/v1/invoices/${encodeURIComponent(invoiceId)}/lines`,
      auth,
      params: { limit: 100, ...(last === undefined ? {} : { starting_after: last }) },
    });
    lines.push(...page.data);
    if (!page.has_more || lines.at(-1)?.id === undefined) {
      return lines;
    }
  }
}

async function withLines(
  outbound: OutboundHttp,
  api: string,
  auth: StripeAuth,
  invoice: StripeInvoice,
): Promise<StripeInvoice> {
  if (invoice.lines.has_more !== true) {
    return invoice;
  }
  return { ...invoice, lines: { data: await allLines(outbound, api, auth, invoice.id), has_more: false } };
}

export function httpStripe(outbound: OutboundHttp, bases: StripeBases = STRIPE_BASES): StripeGateway {
  const api = bases.api;
  return {
    client: (auth) => ({
      retrieveAccount: () => call(outbound, Identified, { method: "GET", url: `${api}/v1/account`, auth }),
      probe: async (method, path, params) =>
        (await send(outbound, { method, url: `${api}${path}`, auth, params })).status,
      createWebhookEndpoint: (params, idempotencyKey) =>
        call(outbound, z.object({ id: z.string(), secret: z.string() }), {
          method: "POST",
          url: `${api}/v1/webhook_endpoints`,
          auth,
          params,
          idempotencyKey,
        }),
      deleteWebhookEndpoint: async (id) => {
        await call(outbound, Identified, {
          method: "DELETE",
          url: `${api}/v1/webhook_endpoints/${encodeURIComponent(id)}`,
          auth,
        }).catch((error: unknown) => {
          if (!(error instanceof StripeApiError && error.code === "resource_missing")) {
            throw error;
          }
        });
      },
      createBillingPortalConfiguration: (params, idempotencyKey) =>
        call(outbound, Identified, {
          method: "POST",
          url: `${api}/v1/billing_portal/configurations`,
          auth,
          params,
          idempotencyKey,
        }),
      updateSubscription: async (id, params, idempotencyKey) => {
        await call(outbound, Identified, {
          method: "POST",
          url: `${api}/v1/subscriptions/${encodeURIComponent(id)}`,
          auth,
          params,
          idempotencyKey,
        });
      },
      cancelSubscription: async (id, idempotencyKey) => {
        await call(outbound, Identified, {
          method: "DELETE",
          url: `${api}/v1/subscriptions/${encodeURIComponent(id)}`,
          auth,
          idempotencyKey,
        });
      },
      retrieveCheckoutSession: (id) =>
        call(outbound, StripeSession, {
          method: "GET",
          url: `${api}/v1/checkout/sessions/${encodeURIComponent(id)}`,
          auth,
        }),
      expireCheckoutSession: async (id, idempotencyKey) => {
        await call(outbound, Identified, {
          method: "POST",
          url: `${api}/v1/checkout/sessions/${encodeURIComponent(id)}/expire`,
          auth,
          idempotencyKey,
        });
      },
      createRefund: (params, idempotencyKey) =>
        call(outbound, Identified, { method: "POST", url: `${api}/v1/refunds`, auth, params, idempotencyKey }),
      retrieveSubscription: (id) =>
        call(outbound, StripeSubscription, {
          method: "GET",
          url: `${api}/v1/subscriptions/${encodeURIComponent(id)}`,
          auth,
          params: { expand: ["items.data.price.product"] },
        }),
      listPaidInvoices: (subscriptionId) =>
        allInvoices(outbound, api, auth, { subscription: subscriptionId, status: "paid" }),
      listSubscriptionInvoices: (subscriptionId, createdFrom) =>
        allInvoices(outbound, api, auth, { subscription: subscriptionId, created: { gte: createdFrom } }),
      listInvoiceLines: (invoiceId) => allLines(outbound, api, auth, invoiceId),
      retrieveInvoice: (id) =>
        call(outbound, StripeInvoice, { method: "GET", url: `${api}/v1/invoices/${encodeURIComponent(id)}`, auth }),
      retrieveCharge: (id) =>
        call(outbound, StripeCharge, { method: "GET", url: `${api}/v1/charges/${encodeURIComponent(id)}`, auth }),
      retrieveDispute: (id) =>
        call(outbound, StripeDispute, { method: "GET", url: `${api}/v1/disputes/${encodeURIComponent(id)}`, auth }),
      retrievePaymentIntent: (id) =>
        call(outbound, StripePaymentIntent, {
          method: "GET",
          url: `${api}/v1/payment_intents/${encodeURIComponent(id)}`,
          auth,
        }),
      invoiceOfPaymentIntent: async (paymentIntentId) => {
        const page = await call(outbound, InvoicePayments, {
          method: "GET",
          url: `${api}/v1/invoice_payments`,
          auth,
          params: { payment: { type: "payment_intent", payment_intent: paymentIntentId }, limit: 1 },
        });
        return page.data[0]?.invoice ?? null;
      },
      paymentIntentOfInvoice: async (invoiceId) => {
        const page = await call(outbound, InvoicePayments, {
          method: "GET",
          url: `${api}/v1/invoice_payments`,
          auth,
          params: { invoice: invoiceId, limit: 1 },
        });
        return page.data[0]?.payment.payment_intent ?? null;
      },
      createProduct: (params, idempotencyKey) =>
        call(outbound, Identified, { method: "POST", url: `${api}/v1/products`, auth, params, idempotencyKey }),
      previewInvoice: (params) =>
        call(outbound, StripeInvoicePreview, {
          method: "POST",
          url: `${api}/v1/invoices/create_preview`,
          auth,
          params,
        }),
      createBillingPortalSession: (params) =>
        call(outbound, z.object({ url: z.string().url() }), {
          method: "POST",
          url: `${api}/v1/billing_portal/sessions`,
          auth,
          params,
        }),
      listCustomerInvoices: async (customer, limit) =>
        (
          await call(outbound, z.object({ data: z.array(StripeCustomerInvoice) }), {
            method: "GET",
            url: `${api}/v1/invoices`,
            auth,
            params: { customer, limit },
          })
        ).data,
      createCustomer: (params, idempotencyKey) =>
        call(outbound, Identified, { method: "POST", url: `${api}/v1/customers`, auth, params, idempotencyKey }),
      createSubscriptionItem: (params, idempotencyKey) =>
        call(outbound, Identified, {
          method: "POST",
          url: `${api}/v1/subscription_items`,
          auth,
          params,
          idempotencyKey,
        }),
      updateSubscriptionItem: (id, params, idempotencyKey) =>
        call(outbound, Identified, {
          method: "POST",
          url: `${api}/v1/subscription_items/${encodeURIComponent(id)}`,
          auth,
          params,
          idempotencyKey,
        }),
      deleteSubscriptionItem: async (id, params, idempotencyKey) => {
        await call(outbound, Identified, {
          method: "DELETE",
          url: `${api}/v1/subscription_items/${encodeURIComponent(id)}`,
          auth,
          params,
          idempotencyKey,
        }).catch((error: unknown) => {
          if (!(error instanceof StripeApiError && error.code === "resource_missing")) {
            throw error;
          }
        });
      },
      createInvoice: (params, idempotencyKey) =>
        call(outbound, StripeInvoice, { method: "POST", url: `${api}/v1/invoices`, auth, params, idempotencyKey }),
      createInvoiceItem: (params, idempotencyKey) =>
        call(outbound, Identified, { method: "POST", url: `${api}/v1/invoiceitems`, auth, params, idempotencyKey }),
      updateInvoiceItem: (id, params, idempotencyKey) =>
        call(outbound, Identified, {
          method: "POST",
          url: `${api}/v1/invoiceitems/${encodeURIComponent(id)}`,
          auth,
          params,
          idempotencyKey,
        }),
      updateInvoice: (id, params, idempotencyKey) =>
        call(outbound, StripeInvoice, {
          method: "POST",
          url: `${api}/v1/invoices/${encodeURIComponent(id)}`,
          auth,
          params,
          idempotencyKey,
        }),
      finalizeInvoice: (id, idempotencyKey) =>
        call(outbound, StripeInvoice, {
          method: "POST",
          url: `${api}/v1/invoices/${encodeURIComponent(id)}/finalize`,
          auth,
          idempotencyKey,
        }),
      voidInvoice: (id, idempotencyKey) =>
        call(outbound, StripeInvoice, {
          method: "POST",
          url: `${api}/v1/invoices/${encodeURIComponent(id)}/void`,
          auth,
          idempotencyKey,
        }),
      searchInvoices: async (query) =>
        (
          await call(outbound, z.object({ data: z.array(StripeInvoice) }), {
            method: "GET",
            url: `${api}/v1/invoices/search`,
            auth,
            params: { query, limit: 100 },
          })
        ).data,
      listCreditNotes: async (invoiceId) =>
        (
          await call(outbound, z.object({ data: z.array(StripeCreditNote) }), {
            method: "GET",
            url: `${api}/v1/credit_notes`,
            auth,
            params: { invoice: invoiceId, limit: 100 },
          })
        ).data,
      createCreditNote: (params, idempotencyKey) =>
        call(outbound, StripeCreditNote, {
          method: "POST",
          url: `${api}/v1/credit_notes`,
          auth,
          params,
          idempotencyKey,
        }),
      createCheckoutSession: (params, idempotencyKey) =>
        call(outbound, StripeCheckoutSession, {
          method: "POST",
          url: `${api}/v1/checkout/sessions`,
          auth,
          params,
          idempotencyKey,
        }),
    }),
    exchangeOAuthCode: async (platformKey, code) => {
      const token = await call(outbound, z.object({ stripe_user_id: z.string(), livemode: z.boolean() }), {
        method: "POST",
        url: `${bases.connect}/oauth/token`,
        auth: { secretKey: platformKey },
        params: { grant_type: "authorization_code", code },
      });
      return { accountId: token.stripe_user_id, livemode: token.livemode };
    },
    deauthorize: async (platformKey, clientId, accountId) => {
      await call(outbound, z.object({ stripe_user_id: z.string() }), {
        method: "POST",
        url: `${bases.connect}/oauth/deauthorize`,
        auth: { secretKey: platformKey },
        params: { client_id: clientId, stripe_user_id: accountId },
      });
    },
  };
}

export const StripeEvent = z.object({
  id: z.string().startsWith("evt_"),
  type: z.string(),
  created: z.number().int(),
  livemode: z.boolean(),
  account: z.string().optional(),
  data: z.object({ object: z.looseObject({ id: z.string().optional() }) }),
});

export type StripeEventPayload = z.infer<typeof StripeEvent>;

function hmacHex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function signWebhookPayload(secret: string, payload: string, at: Date): string {
  const timestamp = Math.floor(at.getTime() / 1000);
  return `t=${timestamp},v1=${hmacHex(secret, `${timestamp}.${payload}`)}`;
}

function invalidSignature() {
  return new AppError("invalid_webhook_signature", defineMessage("the Stripe signature does not match"));
}

export function verifyWebhookSignature(
  payload: string,
  header: string | undefined,
  secrets: readonly string[],
  now: Date,
): StripeEventPayload {
  const parts = (header ?? "").split(",").map((part) => part.split("=", 2));
  const timestamp = Number(parts.find(([key]) => key === "t")?.[1]);
  const signatures = parts.flatMap(([key, value]) => (key === "v1" && value ? [value] : []));
  const isFresh =
    Number.isInteger(timestamp) && Math.abs(now.getTime() / 1000 - timestamp) <= SIGNATURE_TOLERANCE_SECONDS;
  const expected = secrets.map((secret) => hmacHex(secret, `${timestamp}.${payload}`));
  if (!isFresh || !signatures.some((signature) => expected.some((value) => timingSafeEqual(signature, value)))) {
    throw invalidSignature();
  }
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    throw invalidSignature();
  }
  const parsed = StripeEvent.safeParse(json);
  if (!parsed.success) {
    throw invalidSignature();
  }
  return parsed.data;
}
