import type { Db, Tx } from "@marquekey/db";
import { contacts, customers } from "@marquekey/db/customers";
import { orders } from "@marquekey/db/orders";
import { type PaymentLinkStatus, paymentLinks } from "@marquekey/db/payment-links";
import { products } from "@marquekey/db/products";
import type { Interval } from "@marquekey/db/store-settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections } from "@marquekey/db/stripe";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { currencyStep } from "@marquekey/platform/money";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addDays } from "@marquekey/platform/time";
import { and, asc, eq, gt, inArray, lte, or, type SQL, sql } from "drizzle-orm";
import { recordEvent, recordForPrincipal } from "../audit/audit.service.ts";
import { customerForLicense } from "../customers/customers.service.ts";
import { type Actor, actorOf, type BaseDeps, type Deps, type Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enqueueTemplatedEmail } from "../infra/mailer.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { resellerMatches } from "../infra/scope.ts";
import { vendorSetting } from "../infra/settings.ts";
import type { StripeClient } from "../infra/stripe.ts";
import { commercialTermsFor, hasLiveSubscription } from "../license-commercial/license-commercial.service.ts";
import { planForLicense } from "../licenses/licenses.service.ts";
import { checkLicenseTerms, mergeOverrides, NO_OVERRIDES } from "../licenses/licenses.terms.ts";
import { ownedLicense } from "../licenses/licenses.view.ts";
import { modeOf } from "../notifications/notifications.service.ts";
import { expireOrder, expireSession } from "../stripe-connections/stripe-connections.checkouts.ts";
import { connectionClient } from "../stripe-connections/stripe-connections.service.ts";
import { assertLinkKeepsContract, type LinkQuote, type LinkTerm } from "./payment-links.terms.ts";
import { paymentLinkUrl } from "./payment-links.urls.ts";
import { noticeLinkExpired } from "./payment-links.vendor-notices.ts";

export type PaymentLinkRow = typeof paymentLinks.$inferSelect;
type OrderRow = typeof orders.$inferSelect;

export const PAYMENT_LINK_TOKEN_PREFIX = "mk_pay_";

export interface PaymentLinkInput {
  customerId: string;
  contactEmail?: string | undefined;
  planId: string;
  licenseId?: string | undefined;
  term: LinkTerm;
  interval?: Interval | undefined;
  featuresAdd?: string[] | undefined;
  limits?: Record<string, number> | undefined;
  maxActivations?: number | undefined;
  amount: number;
  currency?: string | undefined;
  supportLevel?: string | undefined;
  description?: string | undefined;
  expiresInDays?: number | undefined;
  sendEmail?: boolean | undefined;
}

export interface PaymentLinkQuery extends PageRequest {
  productId?: string | undefined;
  customerId?: string | undefined;
  status?: PaymentLinkStatus | undefined;
}

const LINKS_ORDER: Keyset = { sort: paymentLinks.createdAt, id: paymentLinks.id, direction: "desc" };
const LINK_NOT_FOUND = defineMessage("payment link not found");
const SYSTEM: Actor = { type: "system" };

export function statusAt(row: Pick<PaymentLinkRow, "status" | "expiresAt">, now: Date): PaymentLinkStatus {
  return row.status === "open" && row.expiresAt <= now ? "expired" : row.status;
}

function paymentLinkView(row: PaymentLinkRow, now: Date) {
  const quote = row.quote as unknown as LinkQuote;
  return {
    id: row.id,
    productId: row.productId,
    customerId: row.customerId,
    contactId: row.contactId,
    status: statusAt(row, now),
    quote: {
      planId: quote.planId,
      licenseId: quote.licenseId,
      term: quote.term,
      interval: quote.interval,
      featuresAdd: quote.featuresAdd,
      limits: quote.limits,
      maxActivations: quote.maxActivations,
      amount: quote.amount,
      currency: quote.currency,
      supportLevel: quote.supportLevel,
      description: quote.description,
    },
    orderId: row.orderId,
    expiresAt: row.expiresAt.toISOString(),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function visibleLinks(principal: Principal): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(paymentLinks.vendorId, principal.vendorId),
    eq(paymentLinks.mode, principal.mode),
    resellerMatches(customers.resellerId, principal),
    ids ? inArray(paymentLinks.productId, [...ids]) : undefined,
  );
}

function linksWithCustomer(db: Db | Tx) {
  return db
    .select({ link: paymentLinks })
    .from(paymentLinks)
    .innerJoin(
      customers,
      and(
        eq(customers.vendorId, paymentLinks.vendorId),
        eq(customers.mode, paymentLinks.mode),
        eq(customers.id, paymentLinks.customerId),
      ),
    );
}

async function ownedLink(db: Db | Tx, principal: Principal, id: string, lock?: "update") {
  const query = linksWithCustomer(db).where(and(visibleLinks(principal), eq(paymentLinks.id, id)));
  const [row] = lock ? await query.for(lock, { of: paymentLinks }) : await query;
  if (!row) {
    throw new AppError("not_found", LINK_NOT_FOUND);
  }
  return row.link;
}

async function recipientOf(tx: Tx, principal: Principal, input: Pick<PaymentLinkInput, "customerId" | "contactEmail">) {
  const customer = await customerForLicense(tx, principal, input.customerId);
  const wanted = input.contactEmail?.trim().toLowerCase();
  const [contact] = await tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.vendorId, customer.vendorId),
        eq(contacts.mode, customer.mode),
        eq(contacts.customerId, customer.id),
        wanted === undefined ? undefined : sql`lower(${contacts.email}) = ${wanted}`,
      ),
    )
    .orderBy(sql`${contacts.portalRole} = 'manager' desc`, asc(contacts.createdAt), asc(contacts.id))
    .limit(1);
  if (!contact) {
    throw new AppError(
      "invalid_request",
      wanted === undefined
        ? defineMessage("customerId: the customer has no contact to send the link to")
        : defineMessage("contactEmail: no contact of this customer has this email"),
      {},
      { setting: wanted === undefined ? "customerId" : "contactEmail" },
    );
  }
  return { contact, customer };
}

export async function assertLinksEnabled(db: Db | Tx, scope: { vendorId: string; productId: string; mode: string }) {
  const [settings] = await db
    .select({ isEnabled: storeSettings.paymentLinksEnabled })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  if (!settings?.isEnabled) {
    throw new AppError("payment_links_disabled", defineMessage("payment links are turned off for this product"));
  }
}

function assertBilling(input: PaymentLinkInput) {
  if (input.term === "perpetual" && input.interval !== undefined) {
    throw new AppError(
      "invalid_terms",
      defineMessage("interval: a perpetual license is paid once, without a period"),
      {},
      { setting: "interval" },
    );
  }
  if (input.term !== "perpetual" && input.interval === undefined) {
    throw new AppError(
      "invalid_terms",
      defineMessage("interval: choose the period this payment covers"),
      {},
      { setting: "interval" },
    );
  }
}

async function targetLicense(
  tx: Tx,
  principal: Principal,
  input: PaymentLinkInput,
  owner: { customerId: string; productId: string },
) {
  if (input.licenseId === undefined) {
    return null;
  }
  const license = await ownedLicense(tx, principal, input.licenseId);
  if (license.customerId !== owner.customerId || license.productId !== owner.productId) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
  if (license.status !== "active") {
    throw new AppError("invalid_transition", defineMessage("only an active license can be renewed by a payment link"));
  }
  if (await hasLiveSubscription(tx, license)) {
    throw new AppError("subscription_active", defineMessage("this license already has a live subscription"));
  }
  return license;
}

async function quoteOf(tx: Tx, principal: Principal, input: PaymentLinkInput, now: Date) {
  assertBilling(input);
  const { contact, customer } = await recipientOf(tx, principal, input);
  const { plan, entitlements } = await planForLicense(tx, principal, input.planId);
  const product = await ownedProduct(tx, principal, plan.productId);
  if (product.archivedAt !== null) {
    throw new AppError("not_found", defineMessage("product not found"));
  }
  const scope = { vendorId: principal.vendorId, productId: product.id, mode: principal.mode };
  await assertLinksEnabled(tx, scope);
  const license = await targetLicense(tx, principal, input, { customerId: customer.id, productId: product.id });
  const overrides = mergeOverrides(NO_OVERRIDES, {
    featuresAdd: input.featuresAdd ?? [],
    limits: input.limits ?? {},
    maxActivations: input.maxActivations ?? null,
  });
  await checkLicenseTerms(tx, scope, { plan, entitlements, overrides, addonLimits: {}, metadata: null });
  const commercial = await commercialTermsFor(
    tx,
    scope,
    { channel: "sales" },
    { supportLevel: input.supportLevel, currency: input.currency },
  );
  const step = currencyStep(commercial.currency);
  if (input.amount % step !== 0) {
    throw new AppError(
      "invalid_terms",
      defineMessage("amount: in {currency} the amount is a multiple of {step}"),
      {
        currency: commercial.currency,
        step,
      },
      { setting: "amount" },
    );
  }
  const quote: LinkQuote = {
    planId: plan.id,
    licenseId: license?.id ?? null,
    term: input.term,
    interval: input.interval ?? null,
    featuresAdd: overrides.featuresAdd,
    limits: overrides.limits,
    maxActivations: overrides.maxActivations,
    amount: input.amount,
    currency: commercial.currency,
    supportLevel: commercial.supportLevel,
    description: input.description ?? null,
  };
  await assertLinkKeepsContract(tx, scope, quote, now);
  return { contact, customer, product, quote };
}

interface Recipient {
  email: string;
  name: string | null;
  locale: string;
}

async function emailLink(
  tx: Tx,
  deps: Deps,
  link: PaymentLinkRow,
  recipient: Recipient,
  product: { name: string },
  url: string,
) {
  await enqueueTemplatedEmail(tx, deps, {
    key: "payment_link",
    to: recipient.email,
    locale: recipient.locale,
    vendor: { id: link.vendorId, mode: link.mode === "live" ? "live" : "test" },
    productId: link.productId,
    origin: new URL(url).origin,
    values: {
      "customer.name": recipient.name ?? recipient.email,
      "product.name": product.name,
      "payment.url": url,
      "payment.expiresAt": link.expiresAt.toISOString().slice(0, 10),
    },
  });
}

function placeOf(link: Pick<PaymentLinkRow, "vendorId" | "productId" | "mode">, slug: string) {
  return { vendorId: link.vendorId, productId: link.productId, mode: modeOf(link.mode) ?? "test", slug };
}

export async function createPaymentLink(deps: Deps, principal: Principal, input: PaymentLinkInput) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const { contact, customer, product, quote } = await quoteOf(tx, principal, input, now);
    const days = input.expiresInDays ?? (await vendorSetting(tx, principal.vendorId, "paymentLinks.defaultTtlDays"));
    const token = generateSecret(PAYMENT_LINK_TOKEN_PREFIX);
    const [link] = await tx
      .insert(paymentLinks)
      .values({
        id: newId("pl_", now),
        vendorId: principal.vendorId,
        productId: product.id,
        mode: principal.mode,
        tokenHash: hashSecret(token),
        customerId: customer.id,
        contactId: contact.id,
        quote: quote as unknown as Record<string, unknown>,
        expiresAt: addDays(now, days),
        status: "open",
        createdBy: principal.apiKey?.id ?? principal.userId,
        createdAt: now,
      })
      .returning();
    if (!link) {
      throw new Error("the payment link was not inserted");
    }
    await recordForPrincipal(tx, principal, {
      action: "payment_link.created",
      vendorId: link.vendorId,
      productId: link.productId,
      mode: link.mode,
      customerId: link.customerId,
      licenseId: quote.licenseId,
      at: now,
      data: {
        paymentLinkId: link.id,
        contactId: contact.id,
        term: quote.term,
        interval: quote.interval,
        amount: quote.amount,
        currency: quote.currency,
        expiresAt: link.expiresAt.toISOString(),
      },
    });
    const url = await paymentLinkUrl(deps, tx, placeOf(link, product.slug), token);
    if (input.sendEmail !== false) {
      await emailLink(tx, deps, link, contact, product, url);
    }
    return { paymentLink: paymentLinkView(link, now), url };
  });
}

export async function listPaymentLinks(deps: BaseDeps, principal: Principal, request: PaymentLinkQuery) {
  const window = await pageWindow(deps.db, request, "pl_");
  const now = deps.now();
  const rows = await linksWithCustomer(deps.db)
    .where(
      and(
        visibleLinks(principal),
        request.productId === undefined ? undefined : eq(paymentLinks.productId, request.productId),
        request.customerId === undefined ? undefined : eq(paymentLinks.customerId, request.customerId),
        statusFilter(request.status, now),
        afterPosition(window, LINKS_ORDER),
      ),
    )
    .orderBy(...orderOf(LINKS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.link.createdAt, id: row.link.id }),
    (row) => paymentLinkView(row.link, now),
  );
}

function statusFilter(status: PaymentLinkStatus | undefined, now: Date): SQL | undefined {
  if (status === "expired") {
    return or(
      eq(paymentLinks.status, "expired"),
      and(eq(paymentLinks.status, "open"), lte(paymentLinks.expiresAt, now)),
    );
  }
  if (status === "open") {
    return and(eq(paymentLinks.status, "open"), gt(paymentLinks.expiresAt, now));
  }
  return status === undefined ? undefined : eq(paymentLinks.status, status);
}

export async function getPaymentLink(deps: BaseDeps, principal: Principal, id: string) {
  return paymentLinkView(await ownedLink(deps.db, principal, id), deps.now());
}

function assertOpen(link: PaymentLinkRow, now: Date) {
  if (statusAt(link, now) !== "open") {
    throw new AppError("invalid_transition", defineMessage("only an open payment link can change"));
  }
}

const SETTLED_ORDER_STATUSES = new Set(["paid", "refunded", "mismatch"]);

export async function closePrevious(
  tx: Tx,
  clientOf: (order: OrderRow) => Promise<StripeClient | null>,
  link: PaymentLinkRow,
  actor: Actor,
  at: Date,
) {
  const previous = await currentOrderOf(tx, link);
  if (previous && SETTLED_ORDER_STATUSES.has(previous.status)) {
    return "paid";
  }
  if (previous?.status !== "pending") {
    return "closed";
  }
  const sessionId = previous.stripeCheckoutSessionId;
  const client = sessionId === null ? null : await clientOf(previous);
  if (sessionId !== null && client !== null && (await expireSession(client, sessionId)) === "paid") {
    return "paid";
  }
  await expireOrder(tx, actor, previous, at);
  return "closed";
}

async function orderClient(deps: Deps, tx: Tx, order: OrderRow): Promise<StripeClient | null> {
  if (order.stripeConnectionId === null) {
    return null;
  }
  const [connection] = await tx
    .select()
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.vendorId, order.vendorId),
        eq(stripeConnections.mode, order.mode),
        eq(stripeConnections.id, order.stripeConnectionId),
      ),
    );
  if (!connection || connection.status === "disconnected" || connection.status === "revoked") {
    return null;
  }
  return connectionClient(deps, connection, tx);
}

export async function cancelPaymentLink(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const link = await ownedLink(tx, principal, id, "update");
    assertOpen(link, now);
    const actor = actorOf(principal);
    if ((await closePrevious(tx, (order) => orderClient(deps, tx, order), link, actor, now)) === "paid") {
      throw new AppError("invalid_transition", defineMessage("this payment link was already paid"));
    }
    const [canceled] = await tx
      .update(paymentLinks)
      .set({ status: "canceled" })
      .where(and(eq(paymentLinks.vendorId, link.vendorId), eq(paymentLinks.id, link.id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "payment_link.canceled",
      vendorId: link.vendorId,
      productId: link.productId,
      mode: link.mode,
      customerId: link.customerId,
      at: now,
      data: { paymentLinkId: link.id },
    });
    return paymentLinkView(canceled ?? link, now);
  });
}

export async function resendPaymentLink(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const link = await ownedLink(tx, principal, id, "update");
    assertOpen(link, now);
    const [row] = await tx
      .select({
        recipient: { email: contacts.email, name: contacts.name, locale: contacts.locale },
        product: { name: products.name, slug: products.slug },
      })
      .from(paymentLinks)
      .innerJoin(
        contacts,
        and(
          eq(contacts.vendorId, paymentLinks.vendorId),
          eq(contacts.mode, paymentLinks.mode),
          eq(contacts.id, paymentLinks.contactId),
        ),
      )
      .innerJoin(products, and(eq(products.vendorId, paymentLinks.vendorId), eq(products.id, paymentLinks.productId)))
      .where(and(eq(paymentLinks.vendorId, link.vendorId), eq(paymentLinks.id, link.id)));
    if (!row) {
      throw new AppError("not_found", LINK_NOT_FOUND);
    }
    const { recipient, product } = row;
    await assertLinksEnabled(tx, link);
    const token = generateSecret(PAYMENT_LINK_TOKEN_PREFIX);
    const [rotated] = await tx
      .update(paymentLinks)
      .set({ tokenHash: hashSecret(token) })
      .where(and(eq(paymentLinks.vendorId, link.vendorId), eq(paymentLinks.id, link.id)))
      .returning();
    const current = rotated ?? link;
    await recordForPrincipal(tx, principal, {
      action: "payment_link.resent",
      vendorId: link.vendorId,
      productId: link.productId,
      mode: link.mode,
      customerId: link.customerId,
      at: now,
      data: { paymentLinkId: link.id, contactId: link.contactId },
    });
    const url = await paymentLinkUrl(deps, tx, placeOf(current, product.slug), token);
    await emailLink(tx, deps, current, recipient, product, url);
    return { paymentLink: paymentLinkView(current, now), url };
  });
}

export async function expirePaymentLinks(deps: Pick<BaseDeps, "db" | "now">) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const expired = await tx
      .update(paymentLinks)
      .set({ status: "expired" })
      .where(and(eq(paymentLinks.status, "open"), lte(paymentLinks.expiresAt, now)))
      .returning();
    for (const link of expired) {
      await recordEvent(tx, SYSTEM, {
        action: "payment_link.expired",
        vendorId: link.vendorId,
        productId: link.productId,
        mode: link.mode,
        customerId: link.customerId,
        resellerId: null,
        at: now,
        data: { paymentLinkId: link.id },
      });
      await noticeLinkExpired(tx, link, link.expiresAt, now);
    }
  });
}

async function currentOrderOf(tx: Tx, link: PaymentLinkRow) {
  if (link.orderId === null) {
    return null;
  }
  const [row] = await tx
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, link.vendorId),
        eq(orders.productId, link.productId),
        eq(orders.mode, link.mode),
        eq(orders.id, link.orderId),
      ),
    )
    .for("update");
  return row ?? null;
}
