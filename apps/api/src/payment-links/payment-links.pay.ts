import type { Db, Tx } from "@marquekey/db";
import { contacts, customers } from "@marquekey/db/customers";
import { orders } from "@marquekey/db/orders";
import { paymentLinks } from "@marquekey/db/payment-links";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { hashSecret } from "@marquekey/platform/secrets";
import { addMinutes } from "@marquekey/platform/time";
import { and, eq, isNull } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertCheckoutAllowed, assertNewSaleAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import { assertFloatingSale } from "../enterprise/floating-pool/floating-pool.service.ts";
import type { Actor, Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { readyStripeConnection } from "../infra/products.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import { hasLiveSubscription } from "../license-commercial/license-commercial.service.ts";
import { checkoutParams, releasePending, type StoreRequest, stripeCustomerFor } from "../orders/orders.checkout.ts";
import {
  assertStoreOrigin,
  customerActor,
  invalidToken,
  requireStoreCustomer,
  type StoreHost,
  storeCustomerOf,
  storeHostOf,
} from "../store-accounts/store-accounts.session.ts";
import { connectionClient, stripeFailure } from "../stripe-connections/stripe-connections.service.ts";
import {
  assertLinksEnabled,
  closePrevious,
  PAYMENT_LINK_TOKEN_PREFIX,
  type PaymentLinkRow,
  statusAt,
} from "./payment-links.service.ts";
import { assertLinkKeepsContract, type LinkOrderTerms, type LinkQuote, monthsOfQuote } from "./payment-links.terms.ts";

export interface PayRequest extends StoreRequest {
  token: string;
  origin?: string | undefined;
}

interface FoundLink {
  link: PaymentLinkRow;
  product: { id: string; name: string; slug: string };
  customerName: string;
  recipient: string;
}

type PayOutcome = { status: "checkout"; url: string } | { status: "paid" };

function maskedEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

function sameEmail(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

async function findLink(db: Db | Tx, host: StoreHost, token: string, lock?: "update"): Promise<FoundLink> {
  if (!token.startsWith(PAYMENT_LINK_TOKEN_PREFIX)) {
    throw invalidToken();
  }
  const query = db
    .select({
      link: paymentLinks,
      product: { id: products.id, name: products.name, slug: products.slug },
      customerName: customers.name,
      recipient: contacts.email,
    })
    .from(paymentLinks)
    .innerJoin(products, and(eq(products.vendorId, paymentLinks.vendorId), eq(products.id, paymentLinks.productId)))
    .innerJoin(
      customers,
      and(
        eq(customers.vendorId, paymentLinks.vendorId),
        eq(customers.mode, paymentLinks.mode),
        eq(customers.id, paymentLinks.customerId),
      ),
    )
    .innerJoin(
      contacts,
      and(
        eq(contacts.vendorId, paymentLinks.vendorId),
        eq(contacts.mode, paymentLinks.mode),
        eq(contacts.id, paymentLinks.contactId),
      ),
    )
    .where(
      and(
        eq(paymentLinks.tokenHash, hashSecret(token)),
        eq(paymentLinks.vendorId, host.vendorId),
        eq(paymentLinks.mode, host.mode),
        host.productId === null ? undefined : eq(paymentLinks.productId, host.productId),
        isNull(products.archivedAt),
        resellerMatches(customers.resellerId, host),
      ),
    );
  const [row] = lock ? await query.for(lock, { of: paymentLinks }) : await query;
  if (!row) {
    throw invalidToken();
  }
  return row;
}

function assertUsable(found: FoundLink, now: Date) {
  const status = statusAt(found.link, now);
  if (status !== "open" && status !== "paid") {
    throw invalidToken();
  }
  return status;
}

async function planName(db: Db | Tx, link: PaymentLinkRow, quote: LinkQuote) {
  const [plan] = await db
    .select({ name: plans.name })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, link.vendorId),
        eq(plans.productId, link.productId),
        eq(plans.mode, link.mode),
        eq(plans.id, quote.planId),
      ),
    );
  return plan?.name ?? "";
}

export async function viewPaymentLink(deps: Deps, request: PayRequest) {
  const host = await storeHostOf(deps, request.hostname, request.access);
  const now = deps.now();
  const found = await findLink(deps.db, host, request.token);
  const status = assertUsable(found, now);
  if (status === "open") {
    await assertLinksEnabled(deps.db, found.link);
    await assertLinkSaleAllowed(deps, found.link);
  }
  const quote = found.link.quote as unknown as LinkQuote;
  const buyer = await storeCustomerOf(deps, host, request.cookieOf(host.mode));
  return {
    status,
    product: { name: found.product.name, slug: found.product.slug },
    customerName: found.customerName,
    recipient: maskedEmail(found.recipient),
    isSignedIn: buyer !== null,
    isRecipient: buyer === null ? null : sameEmail(buyer.email, found.recipient),
    expiresAt: found.link.expiresAt.toISOString(),
    quote: {
      planName: await planName(deps.db, found.link, quote),
      term: quote.term,
      interval: quote.interval,
      amount: quote.amount,
      currency: quote.currency,
      maxActivations: quote.maxActivations,
      description: quote.description,
      isRenewal: quote.licenseId !== null,
    },
  };
}

function orderTerms(
  link: PaymentLinkRow,
  quote: LinkQuote,
  place: { origin: string; slug: string; orderId: string; item: string },
  expiresAt: Date,
): LinkOrderTerms {
  const months = monthsOfQuote(quote);
  return {
    request: { instances: 1, paymentLinkId: link.id },
    planId: quote.planId,
    quote: {
      kind: quote.term === "subscription" ? "subscription" : "perpetual",
      amount: quote.amount,
      unitAmount: quote.amount,
      supportAmount: 0,
      months,
      currency: quote.currency,
    },
    checkout: {
      expiresAt: expiresAt.toISOString(),
      successUrl: `${place.origin}/${place.slug}/orders/${place.orderId}`,
      cancelUrl: `${place.origin}/pay/canceled`,
      licenseItem: place.item,
      supportItem: null,
    },
    link: { ...quote, id: link.id },
  };
}

async function assertTargetFree(tx: Tx, link: PaymentLinkRow, quote: LinkQuote, actor: Actor, at: Date) {
  if (quote.licenseId === null) {
    return;
  }
  const scope = { vendorId: link.vendorId, productId: link.productId, mode: link.mode };
  const license = { ...scope, id: quote.licenseId };
  if (await hasLiveSubscription(tx, license)) {
    throw new AppError("subscription_active", defineMessage("this license already has a live subscription"));
  }
  await releasePending(tx, scope, quote.licenseId, actor, at);
}

async function assertLinkSaleAllowed(deps: Deps, link: PaymentLinkRow) {
  const quote = link.quote as unknown as LinkQuote;
  if (quote.licenseId === null) {
    await assertNewSaleAllowed(deps, link);
    await assertFloatingSale(deps, { vendorId: link.vendorId, planId: quote.planId });
  } else {
    await assertCheckoutAllowed(deps, link);
  }
}

export async function payPaymentLink(deps: Deps, request: PayRequest): Promise<PayOutcome> {
  const host = await storeHostOf(deps, request.hostname, request.access);
  assertStoreOrigin(host, request.origin);
  if (host.resellerId !== null) {
    throw new AppError("reseller_checkout_closed", defineMessage("this store does not take new purchases right now"));
  }
  const found = await findLink(deps.db, host, request.token);
  if (assertUsable(found, deps.now()) === "paid") {
    return { status: "paid" };
  }
  await assertLinksEnabled(deps.db, found.link);
  await assertLinkSaleAllowed(deps, found.link);
  const connection = await readyStripeConnection(deps.db, found.link);
  const buyer = await requireStoreCustomer(deps, host, request.cookieOf(host.mode));
  if (!sameEmail(buyer.email, found.recipient)) {
    throw new AppError("forbidden", defineMessage("this payment link was sent to another email address"));
  }
  const max = await instanceSetting(deps.db, "store.checkoutsPerCustomerPerHour");
  await enforceRateLimit(deps.db, `store:checkout:${buyer.id}`, { max, seconds: 3600 }, deps.now());
  const client = await connectionClient(deps, connection);
  const stripeCustomerId = await stripeCustomerFor(deps, client, connection, found.link.customerId, buyer.email).catch(
    (error: unknown) => {
      throw stripeFailure(error);
    },
  );
  const ttl = await vendorSetting(deps.db, host.vendorId, "store.checkoutSessionTtlMinutes");
  const actor = customerActor(buyer);
  return deps.db.transaction(async (tx): Promise<PayOutcome> => {
    const now = deps.now();
    const locked = await findLink(tx, host, request.token, "update");
    if (assertUsable(locked, now) === "paid") {
      return { status: "paid" };
    }
    const link = locked.link;
    const quote = link.quote as unknown as LinkQuote;
    await assertLinkKeepsContract(tx, link, quote, now);
    if ((await closePrevious(tx, async () => client, link, actor, now)) === "paid") {
      return { status: "paid" };
    }
    await assertTargetFree(tx, link, quote, actor, now);
    const id = newId("ord_", now);
    const item = [found.product.name, await planName(tx, link, quote)].filter((part) => part !== "").join(": ");
    const terms = orderTerms(
      link,
      quote,
      { origin: `${host.origin}${host.prefix}`, slug: found.product.slug, orderId: id, item },
      addMinutes(now, ttl),
    );
    const [order] = await tx
      .insert(orders)
      .values({
        id,
        vendorId: link.vendorId,
        productId: link.productId,
        mode: link.mode,
        kind: "payment_link",
        storeCustomerId: buyer.id,
        customerId: link.customerId,
        licenseId: quote.licenseId,
        terms: terms as unknown as Record<string, unknown>,
        amount: quote.amount,
        currency: quote.currency,
        status: "pending",
        stripeConnectionId: connection.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!order) {
      throw new Error("the order was not inserted");
    }
    await recordEvent(tx, actor, {
      action: "order.created",
      vendorId: order.vendorId,
      productId: order.productId,
      mode: order.mode,
      customerId: order.customerId,
      licenseId: order.licenseId,
      resellerId: order.resellerId,
      at: now,
      data: { orderId: order.id, kind: order.kind, amount: order.amount, currency: order.currency },
    });
    const { lines, params } = checkoutParams(order, stripeCustomerId);
    const total = lines.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0);
    if (total !== order.amount) {
      throw new Error(`the checkout lines add up to ${total} instead of ${order.amount}`);
    }
    const session = await client.createCheckoutSession(params, order.id).catch((error: unknown) => {
      throw stripeFailure(error);
    });
    await tx.update(orders).set({ stripeCheckoutSessionId: session.id }).where(eq(orders.id, order.id));
    await tx
      .update(paymentLinks)
      .set({ orderId: order.id })
      .where(and(eq(paymentLinks.vendorId, link.vendorId), eq(paymentLinks.id, link.id)));
    return { status: "checkout", url: session.url };
  });
}
