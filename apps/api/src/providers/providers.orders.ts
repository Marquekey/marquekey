import { contacts, customers } from "@marquekey/db/customers";
import { orders } from "@marquekey/db/orders";
import { type ProviderEventResult, providerMappings, providerSubscriptions } from "@marquekey/db/providers";
import { resolveLocale, SOURCE_LOCALE } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { formatMoney } from "@marquekey/platform/money";
import { addDays, addHours } from "@marquekey/platform/time";
import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { placeRules } from "../activations/activations.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import { contactsOf } from "../customers/customers.service.ts";
import { licenseMailContext, sendCustomerMail } from "../emails/emails.customer.ts";
import type { Actor, Deps, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import type { ProviderClient, ProviderPurchaseTerms, ProviderSubscriptionState } from "../infra/providers.ts";
import { vendorSetting } from "../infra/settings.ts";
import {
  type CommercialTerms,
  commercialTermsFor,
  commercialTermsOf,
  hasLiveSubscription,
  licenseCommercialOf,
} from "../license-commercial/license-commercial.service.ts";
import { emailLicenseKey } from "../licenses/licenses.keys.ts";
import {
  applyStoreTerms,
  issueStoreLicense,
  lockStoreLicense,
  type PaymentSuspension,
  type StoreLicenseScope,
  type StoreLicenseTerms,
} from "../licenses/licenses.store.ts";
import { overridesFor } from "../licenses/licenses.terms.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { renewalMarginDays } from "../prices/prices.scope.ts";
import { orderOfPurchaseToken } from "../provider-purchases/provider-purchases.service.ts";
import { markTrialConverted } from "../trials/trials.service.ts";
import type { ProviderRow } from "./providers.service.ts";

export type OrderRow = typeof orders.$inferSelect;
export type MappingRow = typeof providerMappings.$inferSelect;

export const SYSTEM: Actor = { type: "system" };

export interface PurchaseContext {
  deps: Deps;
  tx: Tx;
  provider: ProviderRow;
  client: ProviderClient;
  purchaseRef: string;
  terms: ProviderPurchaseTerms;
  readAt: Date;
  isTokenUnread: boolean;
}

export interface Applied {
  result: ProviderEventResult;
  payment: { amount: number; currency: string } | null;
  isChanged: boolean;
  after: (() => Promise<void>) | null;
}

export interface PreviousTerms {
  planId: string;
  maxActivations: number;
  commercial: CommercialTerms;
}

export interface ProviderOrderState {
  mappingId: string;
  externalRef: string;
  quantity: number;
  readAt: string;
  refundedAmount: number;
  isDisputed: boolean;
  previous: PreviousTerms | null;
}

export const applied = (result: ProviderEventResult, extra: Partial<Applied> = {}): Applied => ({
  result,
  payment: null,
  isChanged: false,
  after: null,
  ...extra,
});

export function orderState(order: Pick<OrderRow, "terms">): ProviderOrderState {
  return (order.terms as unknown as { provider: ProviderOrderState }).provider;
}

export function paymentOf(terms: ProviderPurchaseTerms) {
  return { amount: terms.amount, currency: terms.currency.toLowerCase() };
}

export function scopeOfOrder(order: OrderRow): StoreLicenseScope {
  return { vendorId: order.vendorId, productId: order.productId, mode: order.mode, resellerId: order.resellerId };
}

export async function mappingOf(ctx: Pick<PurchaseContext, "tx" | "provider">, externalRef: string) {
  const { tx, provider } = ctx;
  const [mapping] = await tx
    .select()
    .from(providerMappings)
    .where(
      and(
        eq(providerMappings.vendorId, provider.vendorId),
        eq(providerMappings.mode, provider.mode),
        eq(providerMappings.providerId, provider.id),
        eq(providerMappings.externalRef, externalRef),
      ),
    );
  return mapping ?? null;
}

export async function markMismatch(ctx: PurchaseContext, reason: string, productId: string | null): Promise<Applied> {
  const { tx, provider, purchaseRef } = ctx;
  const at = ctx.deps.now();
  const data = { providerId: provider.id, purchaseRef, reason };
  await recordEvent(tx, SYSTEM, {
    action: "provider.event_mismatch",
    vendorId: provider.vendorId,
    mode: provider.mode,
    productId,
    at,
    data,
  });
  await emitNotice(tx, {
    type: "provider.event_mismatch",
    vendorId: provider.vendorId,
    resellerId: null,
    mode: modeOf(provider.mode),
    subject: { type: "payment_provider", ref: provider.id, name: provider.accountLabel },
    data,
    dedupeKey: `provider.event_mismatch:${provider.id}:${purchaseRef}:${reason}`,
    at,
  });
  return applied("mismatch");
}

export function reasonOf(error: AppError): string {
  return error.code === "marquekey_limit_reached" ? "limit_reached" : error.code;
}

export function suspensionOf(terms: ProviderPurchaseTerms, isPerpetual: boolean): PaymentSuspension | null {
  if (terms.isDisputed) {
    return "dispute";
  }
  return isPerpetual && terms.isFullyRefunded ? "refund" : null;
}

export function commercialOf(ctx: PurchaseContext, mapping: MappingRow): Promise<CommercialTerms> {
  const scope = { vendorId: mapping.vendorId, productId: mapping.productId, mode: mapping.mode };
  const payment = paymentOf(ctx.terms);
  return commercialTermsFor(
    ctx.tx,
    scope,
    { channel: "provider", providerId: ctx.provider.id },
    {
      supportLevel: mapping.supportLevelKey ?? undefined,
      priceAmount: payment.amount,
      currency: payment.currency,
      interval: mapping.interval,
      addons: { limit: mapping.addons.limit ?? {} },
    },
  );
}

async function licenseTerms(
  ctx: PurchaseContext,
  mapping: MappingRow,
  suspension: PaymentSuspension | null,
): Promise<StoreLicenseTerms> {
  const scope = { vendorId: mapping.vendorId, productId: mapping.productId, mode: mapping.mode };
  const subscription = mapping.perpetual ? null : ctx.terms.subscription;
  const periodEnd = subscription?.periodEnd ?? null;
  const isTrial = subscription?.status === "trialing";
  const margin = periodEnd === null || isTrial ? 0 : await renewalMarginDays(ctx.tx, scope);
  return {
    planId: mapping.planId,
    term: mapping.perpetual ? "perpetual" : "subscription",
    featuresAdd: [],
    maxActivations: mapping.instances * ctx.terms.quantity,
    paidThroughAt: periodEnd,
    contractEndsAt: periodEnd === null ? null : addDays(periodEnd, margin),
    suspension,
    commercial: await commercialOf(ctx, mapping),
  };
}

export async function customerOfBuyer(
  ctx: Pick<PurchaseContext, "tx" | "provider" | "terms">,
  at: Date,
): Promise<string> {
  const { tx, provider, terms } = ctx;
  const email = terms.buyer.email.trim();
  const { vendorId, mode } = provider;
  const lockKey = `providers:customer:${vendorId}:${mode}:${email.toLowerCase()}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
  const [existing] = await tx
    .select({ id: customers.id })
    .from(contacts)
    .innerJoin(
      customers,
      and(
        eq(customers.vendorId, contacts.vendorId),
        eq(customers.mode, contacts.mode),
        eq(customers.id, contacts.customerId),
      ),
    )
    .where(
      and(
        eq(contacts.vendorId, vendorId),
        eq(contacts.mode, mode),
        sql`lower(${contacts.email}) = ${email.toLowerCase()}`,
        isNull(customers.resellerId),
        isNull(customers.archivedAt),
      ),
    )
    .orderBy(asc(customers.createdAt), asc(customers.id))
    .limit(1);
  if (existing) {
    return existing.id;
  }
  const customerId = newId("cus_", at);
  await tx.insert(customers).values({
    id: customerId,
    vendorId,
    mode,
    name: terms.buyer.name ?? email,
    createdAt: at,
    updatedAt: at,
  });
  const contactId = newId("con_", at);
  await tx.insert(contacts).values({
    id: contactId,
    vendorId,
    mode,
    customerId,
    email,
    name: terms.buyer.name,
    locale: SOURCE_LOCALE,
    portalRole: "manager",
    createdAt: at,
  });
  const event = { vendorId, mode, at, customerId, resellerId: null };
  await recordEvent(tx, SYSTEM, { ...event, action: "customer.created", data: { customerId, contacts: 1 } });
  await recordEvent(tx, SYSTEM, { ...event, action: "contact.created", data: { customerId, contactId } });
  return customerId;
}

export async function saveSubscription(
  ctx: Pick<PurchaseContext, "deps" | "tx" | "provider" | "readAt">,
  scope: { vendorId: string; productId: string; mode: string },
  licenseId: string,
  state: ProviderSubscriptionState,
) {
  const values = {
    status: state.status,
    externalCustomerId: state.customerId,
    currentPeriodEnd: state.periodEnd,
    cancelAtPeriodEnd: state.cancelAtPeriodEnd,
    syncedAt: ctx.readAt,
  };
  await ctx.tx
    .insert(providerSubscriptions)
    .values({
      id: newId("pps_", ctx.deps.now()),
      vendorId: scope.vendorId,
      productId: scope.productId,
      mode: scope.mode,
      providerId: ctx.provider.id,
      licenseId,
      externalSubscriptionId: state.id,
      ...values,
    })
    .onConflictDoUpdate({
      target: [providerSubscriptions.providerId, providerSubscriptions.externalSubscriptionId],
      set: values,
    });
}

async function mailBuyer(
  ctx: PurchaseContext,
  order: OrderRow,
  issued: { license: Awaited<ReturnType<typeof issueStoreLicense>>["license"]; licenseKey: string },
) {
  const { tx, deps, terms } = ctx;
  const all = await contactsOf(tx, order, order.customerId);
  const own = all.filter((contact) => contact.email.toLowerCase() === terms.buyer.email.trim().toLowerCase());
  const recipients = own.length > 0 ? own : all;
  if (recipients.length === 0) {
    return;
  }
  if (issued.licenseKey !== "") {
    await emailLicenseKey(tx, deps, issued.license, recipients, issued.licenseKey);
  }
  const context = await licenseMailContext(tx, deps, issued.license);
  if (context) {
    const payment = paymentOf(terms);
    await sendCustomerMail(tx, deps, context, {
      key: "order_ready",
      recipients,
      values: (contact) => ({
        "order.total": formatMoney(payment.amount, payment.currency, resolveLocale(contact.locale) ?? SOURCE_LOCALE),
        "portal.url": context.portalUrl,
      }),
    });
  }
}

async function tokenOrder(ctx: PurchaseContext): Promise<OrderRow | null> {
  const { deps, tx, provider, terms } = ctx;
  const orderId = orderOfPurchaseToken(deps.config, terms.token);
  if (orderId === null) {
    return null;
  }
  const [order] = await tx
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.id, orderId),
        eq(orders.vendorId, provider.vendorId),
        eq(orders.mode, provider.mode),
        eq(orders.providerId, provider.id),
        isNull(orders.externalPurchaseRef),
        inArray(orders.status, ["pending", "expired"]),
      ),
    )
    .for("update");
  return order ?? null;
}

export async function awaitsTokenPayment(ctx: PurchaseContext, productId: string): Promise<boolean> {
  const { deps, tx, provider } = ctx;
  const hours = await vendorSetting(tx, provider.vendorId, "providers.syncRetryWindowHours");
  const [order] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, provider.vendorId),
        eq(orders.mode, provider.mode),
        eq(orders.providerId, provider.id),
        eq(orders.productId, productId),
        isNull(orders.externalPurchaseRef),
        inArray(orders.status, ["pending", "expired"]),
        gte(orders.createdAt, addHours(deps.now(), -hours)),
      ),
    )
    .limit(1);
  return order !== undefined;
}

async function previousTerms(tx: Tx, scope: StoreLicenseScope, licenseId: string): Promise<PreviousTerms | null> {
  const license = await lockStoreLicense(tx, scope, licenseId);
  if (license?.term !== "perpetual") {
    return null;
  }
  const overrides = await overridesFor(tx, license);
  return {
    planId: license.planId,
    maxActivations: overrides.maxActivations ?? (await placeRules(tx, license)).maxActivations,
    commercial: commercialTermsOf(await licenseCommercialOf(tx, license)),
  };
}

function firstState(ctx: PurchaseContext, mapping: MappingRow, previous: PreviousTerms | null): ProviderOrderState {
  return {
    mappingId: mapping.id,
    externalRef: ctx.terms.externalRef,
    quantity: ctx.terms.quantity,
    readAt: ctx.readAt.toISOString(),
    refundedAmount: 0,
    isDisputed: false,
    previous,
  };
}

async function placeOrder(ctx: PurchaseContext, mapping: MappingRow, target: OrderRow | null, at: Date) {
  const payment = paymentOf(ctx.terms);
  const paid = {
    externalPurchaseRef: ctx.purchaseRef,
    amount: payment.amount,
    currency: payment.currency,
    status: "paid" as const,
    paidAt: at,
    updatedAt: at,
  };
  if (target) {
    const [updated] = await ctx.tx
      .update(orders)
      .set({ ...paid, kind: mapping.perpetual ? "perpetual" : "subscription" })
      .where(eq(orders.id, target.id))
      .returning();
    return updated ?? null;
  }
  const [inserted] = await ctx.tx
    .insert(orders)
    .values({
      id: newId("ord_", at),
      vendorId: mapping.vendorId,
      productId: mapping.productId,
      mode: mapping.mode,
      kind: mapping.perpetual ? "perpetual" : "subscription",
      customerId: await customerOfBuyer(ctx, at),
      providerId: ctx.provider.id,
      terms: {},
      createdAt: at,
      ...paid,
    })
    .onConflictDoNothing({
      target: [orders.providerId, orders.externalPurchaseRef],
      where: sql`${orders.providerId} is not null`,
    })
    .returning();
  return inserted ?? null;
}

async function issue(ctx: PurchaseContext, mapping: MappingRow, target: OrderRow | null, at: Date) {
  const { terms } = ctx;
  const scope: StoreLicenseScope = {
    vendorId: mapping.vendorId,
    productId: mapping.productId,
    mode: mapping.mode,
    resellerId: target?.resellerId ?? null,
  };
  const targetLicense = target?.licenseId ?? null;
  const previous =
    targetLicense !== null && mapping.perpetual ? await previousTerms(ctx.tx, scope, targetLicense) : null;
  const order = await placeOrder(ctx, mapping, target, at);
  if (!order) {
    return null;
  }
  const suspension = previous ? null : suspensionOf(terms, mapping.perpetual);
  const licenseTermsNow = await licenseTerms(ctx, mapping, suspension);
  const issued =
    targetLicense === null
      ? await issueStoreLicense(ctx.tx, scope, order.customerId, licenseTermsNow, at)
      : { license: await applyStoreTerms(ctx.tx, scope, targetLicense, licenseTermsNow, at), licenseKey: "" };
  const subscription = mapping.perpetual ? null : terms.subscription;
  if (subscription) {
    await saveSubscription(ctx, scope, issued.license.id, subscription);
  }
  const state = firstState(ctx, mapping, previous);
  const [settled] = await ctx.tx
    .update(orders)
    .set({
      licenseId: issued.license.id,
      terms: { ...order.terms, provider: state },
      updatedAt: at,
    })
    .where(eq(orders.id, order.id))
    .returning();
  await recordEvent(ctx.tx, SYSTEM, {
    action: "order.paid",
    vendorId: order.vendorId,
    productId: order.productId,
    mode: order.mode,
    customerId: order.customerId,
    licenseId: issued.license.id,
    resellerId: order.resellerId,
    at,
    data: {
      orderId: order.id,
      kind: order.kind,
      amount: order.amount,
      currency: order.currency,
      retried: false,
      providerId: ctx.provider.id,
    },
  });
  if (targetLicense !== null) {
    await markTrialConverted(ctx.tx, issued.license, "store", SYSTEM, at);
  }
  if (suspension === null) {
    await mailBuyer(ctx, order, issued);
  }
  return settled as OrderRow;
}

async function liveConflict(ctx: PurchaseContext, target: OrderRow | null): Promise<boolean> {
  if (target?.licenseId == null) {
    return false;
  }
  const license = { ...scopeOfOrder(target), id: target.licenseId };
  await lockStoreLicense(ctx.tx, license, license.id);
  return hasLiveSubscription(ctx.tx, license);
}

export async function issuePurchase(
  ctx: PurchaseContext,
  mapping: MappingRow,
): Promise<{ order: OrderRow } | { outcome: Applied } | null> {
  const token = await tokenOrder(ctx);
  const target = token?.productId === mapping.productId ? token : null;
  if (await liveConflict(ctx, target)) {
    return { outcome: await markMismatch(ctx, "live_subscription", mapping.productId) };
  }
  const at = ctx.deps.now();
  try {
    const order = await ctx.tx.transaction((savepoint) => issue({ ...ctx, tx: savepoint }, mapping, target, at));
    return order === null ? null : { order };
  } catch (error) {
    if (!(error instanceof AppError)) {
      throw error;
    }
    return { outcome: await markMismatch(ctx, reasonOf(error), mapping.productId) };
  }
}
