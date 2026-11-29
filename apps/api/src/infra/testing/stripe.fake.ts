import { createHash, randomBytes } from "node:crypto";
import {
  type FormParams,
  StripeApiError,
  type StripeAuth,
  type StripeCharge,
  type StripeCheckoutSession,
  type StripeClient,
  type StripeCreditNote,
  type StripeCustomerInvoice,
  type StripeDispute,
  type StripeGateway,
  type StripeInvoice,
  type StripePaymentIntent,
  type StripeSession,
  type StripeSubscription,
} from "../stripe.ts";

export function fakeAccountIdOf(secretKey: string): string {
  return `acct_${createHash("sha256").update(secretKey).digest("hex").slice(0, 16)}`;
}

export interface FakeEndpoint {
  account: string;
  url: string;
  secret: string;
  enabledEvents: string[];
  apiVersion: string;
  isConnect: boolean;
}

export interface FakeCreated {
  account: string;
  id: string;
  params: FormParams;
  idempotencyKey: string;
}

export interface FakeSubscriptionUpdate {
  account: string;
  id: string;
  params: FormParams;
  idempotencyKey: string;
}

type Operation =
  | "retrieveAccount"
  | "createWebhookEndpoint"
  | "deleteWebhookEndpoint"
  | "createBillingPortalConfiguration"
  | "updateSubscription"
  | "createCustomer"
  | "createCheckoutSession"
  | "expireCheckoutSession"
  | "createRefund"
  | "cancelSubscription"
  | "createProduct"
  | "previewInvoice"
  | "createBillingPortalSession"
  | "subscriptionItems"
  | "invoices"
  | "createInvoice"
  | "createInvoiceItem"
  | "finalizeInvoice"
  | "createCreditNote"
  | "read"
  | "exchangeOAuthCode"
  | "deauthorize";

export interface FakeItemCall {
  account: string;
  operation: string;
  id: string;
  params: FormParams;
  idempotencyKey: string;
}

export interface FakeInvoiceItem {
  account: string;
  id: string;
  customer: string;
  invoice: string | null;
  amount: number;
  metadata: Record<string, string>;
  params: FormParams;
  idempotencyKey: string;
}

export interface FakeCreditNote extends StripeCreditNote {
  account: string;
  lines: { data: { invoice_line_item: string; amount: number }[] };
  invoice: string;
  params: FormParams;
  idempotencyKey: string;
}

type Line = StripeInvoice["lines"]["data"][number];

export class FakeStripe implements StripeGateway {
  readonly accounts = new Map<string, string>();
  readonly revoked = new Set<string>();
  readonly denied = new Map<string, Set<string>>();
  readonly failing = new Map<Operation, (id: string) => boolean>();
  readonly endpoints = new Map<string, FakeEndpoint>();
  readonly portalConfigurations = new Map<string, { account: string; params: FormParams }>();
  readonly subscriptionUpdates: FakeSubscriptionUpdate[] = [];
  readonly oauthCodes = new Map<string, { accountId: string; livemode: boolean }>();
  readonly deauthorized: string[] = [];
  readonly probes: { account: string; method: string; path: string }[] = [];
  readonly keysSeen: string[] = [];
  readonly customers: FakeCreated[] = [];
  readonly checkoutSessions: FakeCreated[] = [];
  readonly sessions = new Map<string, StripeSession>();
  readonly subscriptions = new Map<string, StripeSubscription>();
  readonly invoices = new Map<string, StripeInvoice>();
  readonly charges = new Map<string, StripeCharge>();
  readonly disputes = new Map<string, StripeDispute>();
  readonly paymentIntents = new Map<string, StripePaymentIntent>();
  readonly invoicePayments: { invoice: string; paymentIntent: string }[] = [];
  readonly expiredSessions: { account: string; id: string; idempotencyKey: string }[] = [];
  readonly refunds: FakeCreated[] = [];
  readonly canceledSubscriptions: { account: string; id: string; idempotencyKey: string }[] = [];
  readonly declinedSubscriptions = new Set<string>();
  readonly products: FakeCreated[] = [];
  readonly invoicePreviews: { account: string; params: FormParams }[] = [];
  readonly billingPortalSessions: { account: string; params: FormParams }[] = [];
  readonly customerInvoices = new Map<string, StripeCustomerInvoice[]>();
  readonly subscriptionItemCalls: FakeItemCall[] = [];
  readonly invoiceItems: FakeInvoiceItem[] = [];
  readonly invoiceCalls: FakeItemCall[] = [];
  readonly creditNotes: FakeCreditNote[] = [];
  readonly invoiceCustomers = new Map<string, string>();
  readonly autoAdvance = new Map<string, boolean>();
  linesPageSize: number | null = null;
  private readonly idempotent = new Map<string, { params: string; result: unknown }>();
  private sequence = 0;

  private replayed<T>(account: string, key: string, params: FormParams, create: () => T): T {
    const scoped = `${account}:${key}`;
    const seen = this.idempotent.get(scoped);
    const body = JSON.stringify(params);
    if (seen) {
      if (seen.params !== body) {
        throw new StripeApiError(400, "Keys for idempotent requests can only be used with the same parameters");
      }
      return seen.result as T;
    }
    const result = create();
    this.idempotent.set(scoped, { params: body, result });
    return result;
  }

  forgetIdempotencyKeys() {
    this.idempotent.clear();
  }

  private failStep(operation: Operation, id: string) {
    if (this.failing.get(operation)?.(id)) {
      throw new StripeApiError(503, "Stripe is unavailable");
    }
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_fake${String(this.sequence).padStart(6, "0")}`;
  }

  private paged(invoice: StripeInvoice): StripeInvoice {
    const copy = structuredClone(invoice);
    if (this.linesPageSize !== null && copy.lines.data.length > this.linesPageSize) {
      copy.lines = { data: copy.lines.data.slice(0, this.linesPageSize), has_more: true };
    }
    return copy;
  }

  private found<T>(auth: StripeAuth, map: Map<string, T>, id: string): T {
    this.check("read", auth, id);
    const value = map.get(id);
    if (value === undefined) {
      throw new StripeApiError(404, `No such object: '${id}'`, "resource_missing");
    }
    return structuredClone(value);
  }

  private accountOf(auth: StripeAuth): string {
    return auth.account ?? this.accounts.get(auth.secretKey) ?? fakeAccountIdOf(auth.secretKey);
  }

  private check(operation: Operation, auth: StripeAuth, id = "") {
    this.keysSeen.push(auth.secretKey);
    if (this.revoked.has(auth.secretKey) || (auth.account !== undefined && this.revoked.has(auth.account))) {
      throw new StripeApiError(401, "Invalid API Key provided");
    }
    if (this.failing.get(operation)?.(id)) {
      throw new StripeApiError(503, "Stripe is unavailable");
    }
  }

  private subscriptionOfItem(id: string): StripeSubscription | undefined {
    return [...this.subscriptions.values()].find((subscription) =>
      subscription.items.data.some((item) => item.id === id),
    );
  }

  private productMetadata(id: string): Record<string, string> {
    const created = this.products.find((product) => product.id === id);
    return (created?.params.metadata as Record<string, string> | undefined) ?? {};
  }

  private invoiceOf(auth: StripeAuth, id: string): StripeInvoice {
    this.check("invoices", auth, id);
    const invoice = this.invoices.get(id);
    if (!invoice) {
      throw new StripeApiError(404, `No such invoice: '${id}'`, "resource_missing");
    }
    return invoice;
  }

  private changeDue(invoice: StripeInvoice, delta: number) {
    const remaining = invoice.amount_remaining ?? invoice.amount_due;
    invoice.amount_due += delta;
    invoice.amount_remaining = remaining + delta;
  }

  payInvoice(id: string, amount: number) {
    const invoice = this.invoices.get(id);
    if (invoice?.status !== "open") {
      throw new Error(`invoice ${id} is not open`);
    }
    invoice.amount_remaining = Math.max(0, (invoice.amount_remaining ?? invoice.amount_due) - amount);
    if (invoice.amount_remaining === 0) {
      invoice.status = "paid";
    }
  }

  private creditedOnLine(invoiceId: string, lineId: string): number {
    return this.creditNotes
      .filter((note) => note.invoice === invoiceId && note.status !== "void")
      .flatMap((note) => note.lines.data)
      .filter((line) => line.invoice_line_item === lineId)
      .reduce((sum, line) => sum + line.amount, 0);
  }

  private creditNoteLines(invoice: StripeInvoice, params: FormParams) {
    const lines = (params.lines as { invoice_line_item?: string; amount?: number }[] | undefined) ?? [];
    return lines.map((line) => {
      const entry = invoice.lines.data.find((candidate) => candidate.id === line.invoice_line_item);
      if (!entry?.id) {
        throw new StripeApiError(400, `No such invoice line item: '${line.invoice_line_item}'`);
      }
      const amount = Number(line.amount ?? 0);
      if (this.creditedOnLine(invoice.id, entry.id) + amount > (entry.amount ?? 0)) {
        throw new StripeApiError(
          400,
          `The total amount of all credit notes associated with invoice line item ${entry.id} cannot exceed the invoiced amount (including discounts and taxes) for the line item.`,
        );
      }
      return { invoice_line_item: entry.id, amount };
    });
  }

  private creditNoteAmounts(invoice: StripeInvoice, params: FormParams) {
    const lines = this.creditNoteLines(invoice, params);
    const amount = lines.reduce((sum, line) => sum + line.amount, 0);
    const isUnpaid = invoice.status === "open" || invoice.status === "uncollectible";
    const prePayment = Math.min(amount, isUnpaid ? (invoice.amount_remaining ?? invoice.amount_due) : 0);
    const postPayment = Number(params.credit_amount ?? 0) + Number(params.out_of_band_amount ?? 0);
    if (postPayment !== amount - prePayment) {
      throw new StripeApiError(
        400,
        "The sum of refunds, credit amount, and out of band amount must equal the credit note post_payment_amount.",
      );
    }
    return { amount, prePayment, lines };
  }

  draftRenewal(subscriptionId: string): string {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) {
      throw new Error(`no subscription ${subscriptionId}`);
    }
    const id = this.nextId("in");
    const lines: Line[] = subscription.items.data.map((item) => ({
      id: this.nextId("il"),
      amount: item.quantity * (item.price.unit_amount ?? 0),
      quantity: item.quantity,
      metadata: {},
      period: { start: item.current_period_start, end: item.current_period_end },
      parent: { subscription_item_details: { subscription_item: item.id } },
    }));
    const pending = this.invoiceItems.filter(
      (entry) => entry.invoice === null && entry.customer === subscription.customer,
    );
    for (const entry of pending) {
      entry.invoice = id;
      lines.push({
        id: this.nextId("il"),
        amount: entry.amount,
        quantity: 1,
        metadata: entry.metadata,
        period: { start: 0, end: 0 },
        parent: { invoice_item_details: { invoice_item: entry.id } },
      });
    }
    this.invoices.set(id, {
      id,
      status: "draft",
      metadata: {},
      customer: subscription.customer,
      billing_reason: "subscription_cycle",
      amount_due: lines.reduce((sum, line) => sum + (line.amount ?? 0), 0),
      amount_remaining: lines.reduce((sum, line) => sum + (line.amount ?? 0), 0),
      last_finalization_error: null,
      parent: { subscription_details: { subscription: subscriptionId } },
      lines: { data: lines },
    });
    this.invoiceCustomers.set(id, subscription.customer);
    return id;
  }

  client(auth: StripeAuth): StripeClient {
    return {
      retrieveAccount: async () => {
        this.check("retrieveAccount", auth);
        return { id: this.accountOf(auth) };
      },
      probe: async (method, path) => {
        this.check("retrieveAccount", auth);
        this.probes.push({ account: this.accountOf(auth), method, path });
        if (this.denied.get(auth.secretKey)?.has(path)) {
          return 403;
        }
        return method === "GET" ? 200 : 400;
      },
      createWebhookEndpoint: async (params) => {
        this.check("createWebhookEndpoint", auth);
        const id = this.nextId("we");
        const secret = `whsec_${randomBytes(24).toString("hex")}`;
        this.endpoints.set(id, {
          account: this.accountOf(auth),
          url: String(params.url),
          secret,
          enabledEvents: (params.enabled_events as string[] | undefined) ?? [],
          apiVersion: String(params.api_version),
          isConnect: params.connect === true,
        });
        return { id, secret };
      },
      deleteWebhookEndpoint: async (id) => {
        this.check("deleteWebhookEndpoint", auth, id);
        this.endpoints.delete(id);
      },
      createBillingPortalConfiguration: async (params) => {
        this.check("createBillingPortalConfiguration", auth);
        const id = this.nextId("bpc");
        this.portalConfigurations.set(id, { account: this.accountOf(auth), params });
        return { id };
      },
      updateSubscription: async (id, params, idempotencyKey) => {
        this.check("updateSubscription", auth, id);
        if (params.payment_behavior === "error_if_incomplete" && this.declinedSubscriptions.has(id)) {
          throw new StripeApiError(402, "Your card was declined.", "card_declined");
        }
        this.subscriptionUpdates.push({ account: this.accountOf(auth), id, params, idempotencyKey });
        const known = this.subscriptions.get(id);
        if (known) {
          applyUpdate(known, params, () => this.nextId("si"));
        }
      },
      cancelSubscription: async (id, idempotencyKey) => {
        this.check("cancelSubscription", auth, id);
        this.canceledSubscriptions.push({ account: this.accountOf(auth), id, idempotencyKey });
        const known = this.subscriptions.get(id);
        if (known) {
          known.status = "canceled";
        }
      },
      retrieveCheckoutSession: async (id) => this.found(auth, this.sessions, id),
      expireCheckoutSession: async (id, idempotencyKey) => {
        this.check("expireCheckoutSession", auth, id);
        const known = this.sessions.get(id);
        if (known && known.status !== "open") {
          throw new StripeApiError(
            400,
            `Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of "${known.status}".`,
          );
        }
        if (!known && !this.checkoutSessions.some((session) => session.id === id)) {
          throw new StripeApiError(404, `No such checkout.session: '${id}'`, "resource_missing");
        }
        this.expiredSessions.push({ account: this.accountOf(auth), id, idempotencyKey });
        if (known) {
          known.status = "expired";
        }
      },
      createRefund: async (params, idempotencyKey) => {
        this.check("createRefund", auth, String(params.payment_intent ?? ""));
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, params, () => {
          const intent = this.paymentIntents.get(String(params.payment_intent));
          const charge = intent?.latest_charge ? this.charges.get(intent.latest_charge) : undefined;
          if (!charge) {
            throw new StripeApiError(
              404,
              `No such payment_intent: '${String(params.payment_intent)}'`,
              "resource_missing",
            );
          }
          if (charge.refunded) {
            throw new StripeApiError(400, `Charge ${charge.id} has already been refunded.`, "charge_already_refunded");
          }
          charge.amount_refunded = charge.amount;
          charge.refunded = true;
          const id = this.nextId("re");
          this.refunds.push({ account, id, params, idempotencyKey });
          return { id };
        });
      },
      retrieveSubscription: async (id) => this.found(auth, this.subscriptions, id),
      listPaidInvoices: async (subscriptionId) => {
        this.check("read", auth, subscriptionId);
        return [...this.invoices.values()]
          .filter(
            (invoice) =>
              invoice.status === "paid" && invoice.parent?.subscription_details?.subscription === subscriptionId,
          )
          .map((invoice) => structuredClone(invoice));
      },
      listSubscriptionInvoices: async (subscriptionId) => {
        this.check("read", auth, subscriptionId);
        return [...this.invoices.values()]
          .filter((invoice) => invoice.parent?.subscription_details?.subscription === subscriptionId)
          .map((invoice) => this.paged(invoice));
      },
      listInvoiceLines: async (invoiceId) => structuredClone(this.invoiceOf(auth, invoiceId).lines.data),
      retrieveInvoice: async (id) => this.paged(this.found(auth, this.invoices, id)),
      retrieveCharge: async (id) => this.found(auth, this.charges, id),
      retrieveDispute: async (id) => this.found(auth, this.disputes, id),
      retrievePaymentIntent: async (id) => this.found(auth, this.paymentIntents, id),
      invoiceOfPaymentIntent: async (paymentIntentId) => {
        this.check("read", auth, paymentIntentId);
        return this.invoicePayments.find((payment) => payment.paymentIntent === paymentIntentId)?.invoice ?? null;
      },
      paymentIntentOfInvoice: async (invoiceId) => {
        this.check("read", auth, invoiceId);
        return this.invoicePayments.find((payment) => payment.invoice === invoiceId)?.paymentIntent ?? null;
      },
      createProduct: async (params, idempotencyKey) => {
        this.check("createProduct", auth);
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, params, () => {
          const id = this.nextId("prod");
          this.products.push({ account, id, params, idempotencyKey });
          return { id };
        });
      },
      previewInvoice: async (params) => {
        this.check("previewInvoice", auth);
        this.invoicePreviews.push({ account: this.accountOf(auth), params });
        const subscription = this.subscriptions.get(String(params.subscription));
        const details = params.subscription_details as FormParams | undefined;
        const before = subscription ? totalOf(subscription) : 0;
        const after = subscription
          ? totalOf(applyUpdate(structuredClone(subscription), details ?? {}, () => "si_preview"))
          : 0;
        return { amount_due: Math.max(0, after - before), currency: "usd" };
      },
      createBillingPortalSession: async (params) => {
        this.check("createBillingPortalSession", auth);
        this.billingPortalSessions.push({ account: this.accountOf(auth), params });
        return { url: `https://billing.stripe.test/p/session/${this.nextId("bps")}` };
      },
      listCustomerInvoices: async (customer, limit) => {
        this.check("read", auth, customer);
        return structuredClone((this.customerInvoices.get(customer) ?? []).slice(0, limit));
      },
      createSubscriptionItem: async (params, idempotencyKey) => {
        this.check("subscriptionItems", auth, String(params.subscription ?? ""));
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, params, () => {
          const subscription = this.subscriptions.get(String(params.subscription));
          if (!subscription) {
            throw new StripeApiError(404, `No such subscription: '${String(params.subscription)}'`, "resource_missing");
          }
          const [first] = subscription.items.data;
          const id = this.nextId("si");
          const price = params.price_data as FormParams;
          const product = String(price.product);
          subscription.items.data.push({
            id,
            quantity: Number(params.quantity ?? 1),
            current_period_start: first?.current_period_start ?? 0,
            current_period_end: first?.current_period_end ?? 0,
            metadata: (params.metadata as Record<string, string> | undefined) ?? {},
            price: {
              unit_amount: Number(price.unit_amount),
              recurring: recurringOf(price),
              product: { id: product, metadata: this.productMetadata(product) },
            },
          });
          this.subscriptionItemCalls.push({ account, operation: "create", id, params, idempotencyKey });
          return { id };
        });
      },
      updateSubscriptionItem: async (id, params, idempotencyKey) => {
        this.check("subscriptionItems", auth, id);
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, { id, ...params }, () => {
          const item = this.subscriptionOfItem(id)?.items.data.find((entry) => entry.id === id);
          if (!item) {
            throw new StripeApiError(404, `No such subscription_item: '${id}'`, "resource_missing");
          }
          item.quantity = Number(params.quantity ?? item.quantity);
          const price = params.price_data as FormParams | undefined;
          if (price) {
            const product = String(price.product);
            item.price = {
              unit_amount: Number(price.unit_amount),
              recurring: recurringOf(price),
              product: { id: product, metadata: this.productMetadata(product) },
            };
          }
          this.subscriptionItemCalls.push({ account, operation: "update", id, params, idempotencyKey });
          return { id };
        });
      },
      deleteSubscriptionItem: async (id, params, idempotencyKey) => {
        this.check("subscriptionItems", auth, id);
        const subscription = this.subscriptionOfItem(id);
        this.subscriptionItemCalls.push({
          account: this.accountOf(auth),
          operation: "delete",
          id,
          params,
          idempotencyKey,
        });
        if (subscription) {
          subscription.items.data = subscription.items.data.filter((item) => item.id !== id);
        }
      },
      createInvoice: async (params, idempotencyKey) => {
        this.check("invoices", auth);
        this.failStep("createInvoice", String(params.customer ?? ""));
        const account = this.accountOf(auth);
        const created = this.replayed(account, idempotencyKey, params, () => {
          const id = this.nextId("in");
          this.invoices.set(id, {
            id,
            status: "draft",
            metadata: (params.metadata as Record<string, string> | undefined) ?? {},
            customer: String(params.customer),
            billing_reason: "manual",
            amount_due: 0,
            amount_remaining: 0,
            last_finalization_error: null,
            parent: null,
            lines: { data: [] },
          });
          this.invoiceCustomers.set(id, String(params.customer));
          this.autoAdvance.set(id, params.auto_advance === true);
          this.invoiceCalls.push({ account, operation: "create", id, params, idempotencyKey });
          return id;
        });
        return this.paged(this.invoiceOf(auth, created));
      },
      createInvoiceItem: async (params, idempotencyKey) => {
        this.check("invoices", auth, String(params.invoice ?? ""));
        this.failStep("createInvoiceItem", String(params.invoice ?? ""));
        if (params.customer === undefined) {
          throw new StripeApiError(400, "Must provide customer or customer_account.", "parameter_missing");
        }
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, params, () => {
          const invoiceId = params.invoice === undefined ? null : String(params.invoice);
          const invoice = invoiceId === null ? null : this.invoiceOf(auth, invoiceId);
          if (invoice && invoice.status !== "draft") {
            throw new StripeApiError(400, "You can only add invoice items to draft invoices.", "invoice_not_editable");
          }
          const id = this.nextId("ii");
          const metadata = (params.metadata as Record<string, string> | undefined) ?? {};
          const amount = Number(params.amount ?? Number(params.unit_amount ?? 0) * Number(params.quantity ?? 1));
          const customer = String(params.customer);
          this.invoiceItems.push({
            account,
            id,
            customer,
            invoice: invoiceId,
            amount,
            metadata,
            params,
            idempotencyKey,
          });
          if (invoice) {
            invoice.lines.data.push({
              id: this.nextId("il"),
              amount,
              quantity: 1,
              metadata,
              period: { start: 0, end: 0 },
              parent: { invoice_item_details: { invoice_item: id } },
            });
            this.changeDue(invoice, amount);
          }
          return { id };
        });
      },
      updateInvoiceItem: async (id, params, idempotencyKey) => {
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, { id, ...params }, () => {
          const item = this.invoiceItems.find((entry) => entry.account === account && entry.id === id);
          if (!item) {
            throw new StripeApiError(404, `No such invoiceitem: '${id}'`, "resource_missing");
          }
          const invoice = item.invoice === null ? null : this.invoiceOf(auth, item.invoice);
          if (invoice && invoice.status !== "draft") {
            throw new StripeApiError(
              400,
              "You can only update invoice items of draft invoices.",
              "invoice_not_editable",
            );
          }
          const amount = params.amount === undefined ? item.amount : Number(params.amount);
          item.metadata = { ...item.metadata, ...((params.metadata as Record<string, string> | undefined) ?? {}) };
          const line = invoice?.lines.data.find((entry) => entry.parent?.invoice_item_details?.invoice_item === id);
          if (invoice && line) {
            this.changeDue(invoice, amount - item.amount);
            line.amount = amount;
            line.metadata = item.metadata;
          }
          item.amount = amount;
          return { id };
        });
      },
      updateInvoice: async (id, params, idempotencyKey) => {
        const invoice = this.invoiceOf(auth, id);
        this.invoiceCalls.push({ account: this.accountOf(auth), operation: "update", id, params, idempotencyKey });
        if (params.metadata && typeof params.metadata === "object") {
          invoice.metadata = { ...invoice.metadata, ...(params.metadata as Record<string, string>) };
        }
        if (typeof params.auto_advance === "boolean") {
          this.autoAdvance.set(id, params.auto_advance);
        }
        return this.paged(invoice);
      },
      finalizeInvoice: async (id, idempotencyKey) => {
        this.failStep("finalizeInvoice", id);
        const account = this.accountOf(auth);
        this.replayed(account, idempotencyKey, { id }, () => {
          const invoice = this.invoiceOf(auth, id);
          if (invoice.status !== "draft") {
            throw new StripeApiError(400, "This invoice is already finalized.", "invoice_already_finalized");
          }
          invoice.status = "open";
          invoice.amount_due = invoice.lines.data.reduce((sum, line) => sum + (line.amount ?? 0), 0);
          invoice.amount_remaining = invoice.amount_due;
          this.invoiceCalls.push({ account, operation: "finalize", id, params: {}, idempotencyKey });
          return id;
        });
        return this.paged(this.invoiceOf(auth, id));
      },
      voidInvoice: async (id, idempotencyKey) => {
        const account = this.accountOf(auth);
        this.replayed(account, idempotencyKey, { id }, () => {
          const invoice = this.invoiceOf(auth, id);
          if (invoice.status !== "open" && invoice.status !== "uncollectible") {
            throw new StripeApiError(400, "You can only void open or uncollectible invoices.", "invoice_not_editable");
          }
          invoice.status = "void";
          this.invoiceCalls.push({ account, operation: "void", id, params: {}, idempotencyKey });
          return id;
        });
        return structuredClone(this.invoiceOf(auth, id));
      },
      searchInvoices: async (query) => {
        this.check("read", auth, query);
        const match = /^metadata\['([^']+)'\]:'([^']*)'$/.exec(query);
        if (!match) {
          throw new StripeApiError(400, `Unsupported search query: ${query}`);
        }
        const [, key, value] = match as unknown as [string, string, string];
        return [...this.invoices.values()]
          .filter((invoice) => invoice.metadata[key] === value)
          .map((invoice) => this.paged(invoice));
      },
      listCreditNotes: async (invoiceId) => {
        this.check("read", auth, invoiceId);
        const account = this.accountOf(auth);
        return this.creditNotes
          .filter((note) => note.account === account && note.invoice === invoiceId)
          .map(({ id, status, amount, lines, metadata }) => structuredClone({ id, status, amount, lines, metadata }));
      },
      createCreditNote: async (params, idempotencyKey) => {
        this.check("invoices", auth, String(params.invoice ?? ""));
        this.failStep("createCreditNote", String(params.invoice ?? ""));
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, params, () => {
          const invoice = this.invoiceOf(auth, String(params.invoice ?? ""));
          if (invoice.status === "draft" || invoice.status === "void") {
            throw new StripeApiError(400, `You cannot create a credit note for a ${invoice.status} invoice.`);
          }
          const { amount, prePayment, lines } = this.creditNoteAmounts(invoice, params);
          this.changeDue(invoice, -prePayment);
          if (invoice.status === "open" && invoice.amount_remaining === 0) {
            invoice.status = "paid";
          }
          const note: FakeCreditNote = {
            account,
            id: this.nextId("cn"),
            status: "issued",
            amount,
            lines: { data: lines },
            metadata: (params.metadata as Record<string, string> | undefined) ?? {},
            invoice: invoice.id,
            params,
            idempotencyKey,
          };
          this.creditNotes.push(note);
          return structuredClone({
            id: note.id,
            status: note.status,
            amount: note.amount,
            lines: note.lines,
            metadata: note.metadata,
          });
        });
      },
      createCustomer: async (params, idempotencyKey) => {
        this.check("createCustomer", auth);
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, params, () => {
          const id = `cus_${randomBytes(12).toString("hex")}`;
          this.customers.push({ account, id, params, idempotencyKey });
          return { id };
        });
      },
      createCheckoutSession: async (params, idempotencyKey) => {
        this.check("createCheckoutSession", auth);
        const account = this.accountOf(auth);
        return this.replayed(account, idempotencyKey, params, (): StripeCheckoutSession => {
          const id = `cs_test_${randomBytes(12).toString("hex")}`;
          this.checkoutSessions.push({ account, id, params, idempotencyKey });
          return { id, url: `https://checkout.stripe.test/c/pay/${id}`, expires_at: Number(params.expires_at) };
        });
      },
    };
  }

  async exchangeOAuthCode(platformKey: string, code: string) {
    this.check("exchangeOAuthCode", { secretKey: platformKey });
    const grant = this.oauthCodes.get(code);
    if (!grant) {
      throw new StripeApiError(400, "Authorization code does not exist", "invalid_grant");
    }
    this.oauthCodes.delete(code);
    return grant;
  }

  async deauthorize(platformKey: string, _clientId: string, accountId: string) {
    this.check("deauthorize", { secretKey: platformKey }, accountId);
    this.deauthorized.push(accountId);
  }
}

type Item = StripeSubscription["items"]["data"][number];

function recurringOf(price: FormParams | undefined) {
  const recurring = price?.recurring as FormParams | undefined;
  return recurring
    ? { interval: String(recurring.interval), interval_count: Number(recurring.interval_count ?? 1) }
    : undefined;
}

function totalOf(subscription: StripeSubscription): number {
  return subscription.items.data.reduce((sum, item) => sum + item.quantity * (item.price.unit_amount ?? 0), 0);
}

function applyUpdate(subscription: StripeSubscription, params: FormParams, nextId: () => string): StripeSubscription {
  if (params.metadata && typeof params.metadata === "object") {
    subscription.metadata = { ...subscription.metadata, ...(params.metadata as Record<string, string>) };
  }
  if (typeof params.cancel_at_period_end === "boolean") {
    subscription.cancel_at_period_end = params.cancel_at_period_end;
  }
  const lines = (params.items ?? []) as FormParams[];
  const [first] = subscription.items.data;
  for (const line of lines) {
    const existing = subscription.items.data.find((item) => item.id === line.id);
    if (line.deleted === true) {
      subscription.items.data = subscription.items.data.filter((item) => item.id !== line.id);
      continue;
    }
    const price = line.price_data as FormParams | undefined;
    const product = String(price?.product ?? existing?.price.product.id ?? "");
    const item: Item = existing ?? {
      id: nextId(),
      quantity: 1,
      current_period_start: first?.current_period_start ?? 0,
      current_period_end: first?.current_period_end ?? 0,
      metadata: {},
      price: { unit_amount: 0, product: { id: product, metadata: { item: "support" } } },
    };
    item.quantity = Number(line.quantity ?? item.quantity);
    item.price = {
      unit_amount: Number(price?.unit_amount ?? item.price.unit_amount),
      recurring: recurringOf(price) ?? item.price.recurring,
      product: { id: product, metadata: item.price.product.metadata },
    };
    if (!existing) {
      subscription.items.data.push(item);
    }
  }
  return subscription;
}
