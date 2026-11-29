import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Db, Tx } from "@marquekey/db";
import { customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { type OrderKind, orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { type Labels, storePlans, supportLevels } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeCustomers } from "@marquekey/db/stripe";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays, addMinutes, monthsBefore } from "@marquekey/platform/time";
import { and, eq, isNull, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertCheckoutAllowed, assertNewSaleAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import { assertFloatingSale } from "../enterprise/floating-pool/floating-pool.service.ts";
import { meterCheckoutLines } from "../enterprise/metering/metering.subscription.ts";
import { assertResellerCheckoutOpen, resellerStripeConnection } from "../enterprise/resellers/resellers.brand.ts";
import { assertResellerPlanSale } from "../enterprise/resellers/resellers.plans.ts";
import type { Actor, Deps } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { canonicalJson } from "../infra/json.ts";
import { readyStripeConnection } from "../infra/products.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import { StripeApiError, type StripeClient } from "../infra/stripe.ts";
import { hasLiveSubscription } from "../license-commercial/license-commercial.service.ts";
import { assertContractKept } from "../licenses/licenses.store.ts";
import { CUSTOM_PLAN_SLUG } from "../plans/plans.system.ts";
import { renewalMarginDays, type StoreScope } from "../prices/prices.scope.ts";
import { type QuoteInput, quote, storeScopeOfHost } from "../store/store.quote.ts";
import { companyOfBuyer } from "../store-accounts/store-accounts.service.ts";
import {
  assertStoreOrigin,
  customerActor,
  requireStoreCustomer,
  type StoreAccess,
  type StoreCustomerRow,
  type StoreHost,
  storeHostOf,
} from "../store-accounts/store-accounts.session.ts";
import { expireOrder } from "../stripe-connections/stripe-connections.checkouts.ts";
import {
  type ConnectionRow,
  connectionClient,
  stripeFailure,
} from "../stripe-connections/stripe-connections.service.ts";

export interface CheckoutInput extends QuoteInput {
  targetLicenseId?: string | undefined;
  instance?: string | undefined;
  customerId?: string | undefined;
  companyName?: string | undefined;
}

export interface StoreRequest {
  hostname: string;
  access: StoreAccess;
  cookieOf: (mode: LiveOrTest) => string | undefined;
}

export interface CheckoutRequest extends StoreRequest {
  slug: string;
  origin: string | undefined;
}

export type Quote = Awaited<ReturnType<typeof quote>>;
type OrderRow = typeof orders.$inferSelect;

interface CheckoutTerms {
  expiresAt: string;
  successUrl: string;
  cancelUrl: string;
  licenseItem: string;
  supportItem: string | null;
}

interface CheckoutPlace {
  storeUrl: string;
  licenseItem: string;
  supportItem: string | null;
}

export interface ExtensionTerms {
  from: { instances: number; limits: Record<string, number> };
  to: { instances: number; limits: Record<string, number> };
  appliedAt?: string | undefined;
  revertedAt?: string | undefined;
}

export interface OrderTerms {
  request: Record<string, unknown>;
  planId: string;
  quote: Quote;
  checkout: CheckoutTerms;
  extension?: ExtensionTerms | undefined;
  meterAmount?: number | undefined;
}

export interface ChangeTerms {
  subscriptionKind: "license" | "support";
  direction: "up" | "down";
  planId: string;
  storePlanId: string | null;
  featuresAdd: string[];
  instances: number;
  previousInstances: number;
  interval: string | null;
  limits: Record<string, number>;
  supportLevel: string;
  supportAmount: number;
  priceAmount: number;
  appliedAt?: string | undefined;
}

export interface ChangeOrderTerms {
  request: Record<string, unknown>;
  expiresAt: string;
  change: ChangeTerms;
  periodAmount?: number;
}

function labelOf(labels: Labels, locale: string, fallback: string): string {
  return labels[locale] ?? labels.en ?? Object.values(labels)[0] ?? fallback;
}

export function requestOf(input: CheckoutInput): Record<string, unknown> {
  return {
    storePlanId: input.storePlanId ?? null,
    features: input.features ? [...input.features].sort() : null,
    interval: input.interval,
    instances: input.instances,
    addons: [...input.addons].sort((a, b) => (a.addonId < b.addonId ? -1 : 1)),
    supportLevel: input.supportLevel ?? null,
    offline: input.offline,
    targetLicenseId: input.targetLicenseId ?? null,
    instance: input.instance ?? null,
    customerId: input.customerId ?? null,
    companyName: input.companyName ?? null,
  };
}

export async function checkoutConnection(db: Db, scope: StoreScope): Promise<ConnectionRow> {
  const [settings] = await db
    .select({ checkoutEnabled: storeSettings.checkoutEnabled })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  if (!settings?.checkoutEnabled) {
    throw new AppError("checkout_disabled", defineMessage("checkout is turned off for this product"));
  }
  return scope.resellerId
    ? resellerStripeConnection(db, { ...scope, resellerId: scope.resellerId })
    : readyStripeConnection(db, scope);
}

export async function planOf(db: Db, scope: StoreScope, input: Pick<CheckoutInput, "storePlanId">) {
  if (input.storePlanId === undefined) {
    const [custom] = await db
      .select({ id: plans.id, kind: plans.kind })
      .from(plans)
      .where(
        and(
          eq(plans.vendorId, scope.vendorId),
          eq(plans.productId, scope.productId),
          eq(plans.mode, scope.mode),
          eq(plans.slug, CUSTOM_PLAN_SLUG),
          eq(plans.isSystem, true),
        ),
      );
    if (!custom) {
      throw new Error("the product has no custom plan");
    }
    return { ...custom, label: {} as Labels };
  }
  const [row] = await db
    .select({ id: plans.id, kind: plans.kind, label: storePlans.nameLabels })
    .from(storePlans)
    .innerJoin(
      plans,
      and(
        eq(plans.vendorId, storePlans.vendorId),
        eq(plans.productId, storePlans.productId),
        eq(plans.mode, storePlans.mode),
        eq(plans.id, storePlans.planId),
      ),
    )
    .where(
      and(
        eq(storePlans.vendorId, scope.vendorId),
        eq(storePlans.productId, scope.productId),
        eq(storePlans.mode, scope.mode),
        eq(storePlans.id, input.storePlanId),
        scope.resellerId ? eq(plans.resellerId, scope.resellerId) : isNull(plans.resellerId),
      ),
    );
  if (!row) {
    throw new AppError("not_found", defineMessage("store plan not found"));
  }
  return row;
}

export async function itemNames(db: Db, scope: StoreScope, priced: Quote, presetLabels: Labels, locale: string) {
  const [product] = await db
    .select({ name: products.name })
    .from(products)
    .where(and(eq(products.vendorId, scope.vendorId), eq(products.id, scope.productId)));
  const productName = product?.name ?? "";
  const preset = labelOf(presetLabels, locale, "");
  const licenseItem = preset === "" ? productName : `${productName}: ${preset}`;
  if (priced.kind !== "subscription" || priced.supportAmount === 0 || priced.supportLevel === null) {
    return { licenseItem, supportItem: null };
  }
  const [level] = await db
    .select({ labels: supportLevels.labels })
    .from(supportLevels)
    .where(
      and(
        eq(supportLevels.vendorId, scope.vendorId),
        eq(supportLevels.productId, scope.productId),
        eq(supportLevels.mode, scope.mode),
        eq(supportLevels.key, priced.supportLevel),
      ),
    );
  return {
    licenseItem,
    supportItem: `${productName}: ${labelOf(level?.labels ?? {}, locale, priced.supportLevel)}`,
  };
}

function expiresAtOf(order: Pick<OrderRow, "terms">): Date {
  const terms = order.terms as { checkout?: { expiresAt: string }; expiresAt?: string };
  return new Date(terms.checkout?.expiresAt ?? terms.expiresAt ?? 0);
}

async function assertTarget(
  tx: Tx,
  scope: StoreScope,
  host: StoreHost,
  actor: Actor,
  target: { licenseId: string; customerId: string; planId: string; priced: Quote; offline: boolean },
  now: Date,
) {
  const [license] = await tx
    .select()
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, scope.vendorId),
        eq(licenses.productId, scope.productId),
        eq(licenses.mode, scope.mode),
        eq(licenses.id, target.licenseId),
        eq(licenses.customerId, target.customerId),
        host.resellerId === null ? isNull(licenses.resellerId) : eq(licenses.resellerId, host.resellerId),
      ),
    )
    .for("update");
  if (!license) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
  if (license.status !== "active" || (license.term !== "trial" && license.term !== "subscription")) {
    throw new AppError(
      "invalid_transition",
      defineMessage("only an active subscription license or a trial can be bought again"),
    );
  }
  if (license.term === "trial" && target.offline) {
    throw new AppError(
      "invalid_terms",
      defineMessage("a trial runs online: buy it for an instance with network access"),
    );
  }
  if (license.term === "subscription" && (target.priced.kind !== "subscription" || license.planId !== target.planId)) {
    throw new AppError(
      "invalid_terms",
      defineMessage("buy the same plan again as a subscription, or start a new license"),
    );
  }
  if (await hasLiveSubscription(tx, license)) {
    throw new AppError("subscription_active", defineMessage("this license already has a live subscription"));
  }
  if (target.priced.kind === "subscription") {
    const paidThroughAt = monthsBefore(now, -target.priced.months);
    assertContractKept(license, addDays(paidThroughAt, await renewalMarginDays(tx, scope)));
  }
  await releasePending(tx, scope, license.id, actor, now);
}

export async function releasePending(tx: Tx, scope: StoreScope, licenseId: string, actor: Actor, now: Date) {
  const [pending] = await tx
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, scope.vendorId),
        eq(orders.productId, scope.productId),
        eq(orders.mode, scope.mode),
        eq(orders.licenseId, licenseId),
        eq(orders.status, "pending"),
      ),
    );
  if (pending && expiresAtOf(pending) > now) {
    throw new AppError("change_in_progress", defineMessage("another purchase of this license is waiting for payment"));
  }
  if (pending) {
    await expireOrder(tx, actor, pending, now);
    await tx
      .update(orders)
      .set({ terms: sql`${orders.terms} || '{"unconfirmedExpiry": true}'::jsonb` })
      .where(and(eq(orders.vendorId, pending.vendorId), eq(orders.id, pending.id)));
  }
}

export interface LicenseOrder {
  id: string;
  kind: OrderKind;
  storeCustomerId: string;
  license: { id: string; customerId: string };
  storePlanId: string | null;
  terms: Record<string, unknown>;
  amount: number;
  currency: string;
  stripeConnectionId: string;
  stripeSubscriptionId?: string | undefined;
  effectiveAt?: Date | null | undefined;
}

export async function insertLicenseOrder(tx: Tx, scope: StoreScope, values: LicenseOrder, now: Date) {
  const actor: Actor = { type: "store_customer", id: values.storeCustomerId };
  await releasePending(tx, scope, values.license.id, actor, now);
  const [order] = await tx
    .insert(orders)
    .values({
      id: values.id,
      vendorId: scope.vendorId,
      productId: scope.productId,
      mode: scope.mode,
      kind: values.kind,
      storeCustomerId: values.storeCustomerId,
      customerId: values.license.customerId,
      licenseId: values.license.id,
      storePlanId: values.storePlanId,
      terms: values.terms,
      amount: values.amount,
      currency: values.currency,
      status: "pending",
      stripeConnectionId: values.stripeConnectionId,
      stripeSubscriptionId: values.stripeSubscriptionId ?? null,
      effectiveAt: values.effectiveAt ?? null,
      resellerId: scope.resellerId ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new AppError(
          "change_in_progress",
          defineMessage("another purchase of this license is waiting for payment"),
        );
      }
      throw error;
    });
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
  return order;
}

async function placeOrder(
  deps: Deps,
  scope: StoreScope,
  host: StoreHost,
  buyer: StoreCustomerRow,
  connection: ConnectionRow,
  input: CheckoutInput,
  priced: Quote,
  plan: { id: string; kind: string },
  place: CheckoutPlace,
): Promise<OrderRow> {
  if (input.targetLicenseId === undefined) {
    await assertNewSaleAllowed(deps, scope);
  } else {
    await assertCheckoutAllowed(deps, scope);
  }
  const request = requestOf(input);
  const fingerprint = canonicalJson(request);
  const actor = customerActor(buyer);
  const ttl = await vendorSetting(deps.db, scope.vendorId, "store.checkoutSessionTtlMinutes");
  return deps.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`orders:checkout:${buyer.id}`}, 0))`);
    const now = deps.now();
    const pending = await tx
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.vendorId, scope.vendorId),
          eq(orders.productId, scope.productId),
          eq(orders.mode, scope.mode),
          eq(orders.storeCustomerId, buyer.id),
          eq(orders.status, "pending"),
        ),
      );
    const same = pending.find(
      (order) =>
        order.stripeConnectionId === connection.id &&
        expiresAtOf(order) > now &&
        canonicalJson((order.terms as unknown as OrderTerms).request) === fingerprint,
    );
    if (same) {
      return same;
    }
    const customerId = await companyOfBuyer(tx, deps, host, buyer, input);
    if (input.targetLicenseId !== undefined) {
      await assertTarget(
        tx,
        scope,
        host,
        actor,
        { licenseId: input.targetLicenseId, customerId, planId: plan.id, priced, offline: input.offline },
        now,
      );
    }
    const id = newId("ord_", now);
    const kind: OrderKind = plan.kind === "reseller" ? "reseller" : priced.kind;
    const terms: OrderTerms = {
      request,
      planId: plan.id,
      quote: priced,
      checkout: {
        expiresAt: addMinutes(now, ttl).toISOString(),
        successUrl: `${place.storeUrl}/orders/${id}`,
        cancelUrl: place.storeUrl,
        licenseItem: place.licenseItem,
        supportItem: place.supportItem,
      },
    };
    const [order] = await tx
      .insert(orders)
      .values({
        id,
        vendorId: scope.vendorId,
        productId: scope.productId,
        mode: scope.mode,
        kind,
        storeCustomerId: buyer.id,
        customerId,
        licenseId: input.targetLicenseId ?? null,
        storePlanId: input.storePlanId ?? null,
        terms: terms as unknown as Record<string, unknown>,
        amount: priced.amount,
        currency: priced.currency,
        status: "pending",
        stripeConnectionId: connection.id,
        resellerId: scope.resellerId ?? null,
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
    return order;
  });
}

export async function stripeCustomerFor(
  deps: Deps,
  client: StripeClient,
  connection: ConnectionRow,
  customerId: string,
  email: string,
): Promise<string> {
  const where = and(
    eq(stripeCustomers.vendorId, connection.vendorId),
    eq(stripeCustomers.mode, connection.mode),
    eq(stripeCustomers.stripeConnectionId, connection.id),
    eq(stripeCustomers.customerId, customerId),
  );
  const [known] = await deps.db.select({ id: stripeCustomers.stripeCustomerId }).from(stripeCustomers).where(where);
  if (known) {
    return known.id;
  }
  const [customer] = await deps.db
    .select({ name: customers.name })
    .from(customers)
    .where(
      and(
        eq(customers.vendorId, connection.vendorId),
        eq(customers.mode, connection.mode),
        eq(customers.id, customerId),
      ),
    );
  const created = await client.createCustomer(
    { email, name: customer?.name, metadata: { customerId } },
    `customer:${connection.id}:${customerId}`,
  );
  await deps.db
    .insert(stripeCustomers)
    .values({
      vendorId: connection.vendorId,
      mode: connection.mode,
      stripeConnectionId: connection.id,
      customerId,
      stripeCustomerId: created.id,
      createdAt: deps.now(),
    })
    .onConflictDoNothing();
  const [stored] = await deps.db.select({ id: stripeCustomers.stripeCustomerId }).from(stripeCustomers).where(where);
  return stored?.id ?? created.id;
}

export function checkoutParams(order: OrderRow, stripeCustomerId: string) {
  const terms = order.terms as unknown as OrderTerms;
  const priced = terms.quote;
  const metadata = { orderId: order.id };
  const common = {
    customer: stripeCustomerId,
    client_reference_id: order.id,
    metadata,
    expires_at: Math.floor(Date.parse(terms.checkout.expiresAt) / 1000),
    success_url: terms.checkout.successUrl,
    cancel_url: terms.checkout.cancelUrl,
    payment_method_types: ["card"],
    billing_address_collection: "required",
    tax_id_collection: { enabled: true },
    adaptive_pricing: { enabled: false },
    customer_update: { address: "auto", name: "auto" },
  };
  if (priced.kind === "perpetual") {
    const item = {
      quantity: 1,
      price_data: {
        currency: order.currency,
        unit_amount: priced.amount,
        product_data: { name: terms.checkout.licenseItem, metadata: { item: "license" } },
      },
    };
    return {
      lines: [item],
      params: { ...common, mode: "payment", line_items: [item], payment_intent_data: { metadata } },
    };
  }
  const recurring = { interval: "month", interval_count: priced.months };
  if (order.kind === "support") {
    const support = {
      quantity: 1,
      price_data: {
        currency: order.currency,
        unit_amount: priced.supportAmount,
        recurring,
        product_data: { name: terms.checkout.supportItem ?? terms.checkout.licenseItem, metadata: { item: "support" } },
      },
    };
    return {
      lines: [support],
      params: { ...common, mode: "subscription", line_items: [support], subscription_data: { metadata } },
    };
  }
  const license = {
    quantity: terms.request.instances as number,
    price_data: {
      currency: order.currency,
      unit_amount: priced.unitAmount,
      recurring,
      product_data: { name: terms.checkout.licenseItem, metadata: { item: "license" } },
    },
  };
  const support =
    priced.supportAmount > 0 && terms.checkout.supportItem !== null
      ? [
          {
            quantity: 1,
            price_data: {
              currency: order.currency,
              unit_amount: priced.supportAmount,
              recurring,
              product_data: { name: terms.checkout.supportItem, metadata: { item: "support" } },
            },
          },
        ]
      : [];
  const lines = [license, ...support];
  return {
    lines,
    params: { ...common, mode: "subscription", line_items: lines, subscription_data: { metadata } },
  };
}

export async function failOrder(deps: Deps, buyer: StoreCustomerRow, order: OrderRow) {
  await deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [failed] = await tx
      .update(orders)
      .set({ status: "failed", updatedAt: now })
      .where(and(eq(orders.id, order.id), eq(orders.status, "pending"), isNull(orders.stripeCheckoutSessionId)))
      .returning({ id: orders.id });
    if (!failed) {
      return;
    }
    await recordEvent(tx, customerActor(buyer), {
      action: "order.failed",
      vendorId: order.vendorId,
      productId: order.productId,
      mode: order.mode,
      customerId: order.customerId,
      licenseId: order.licenseId,
      resellerId: order.resellerId,
      at: now,
      data: { orderId: order.id },
    });
  });
}

export async function openSession(deps: Deps, buyer: StoreCustomerRow, connection: ConnectionRow, order: OrderRow) {
  const client = await connectionClient(deps, connection);
  try {
    const stripeCustomerId = await stripeCustomerFor(deps, client, connection, order.customerId, buyer.email);
    const { lines, params } = checkoutParams(order, stripeCustomerId);
    const total = lines.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0);
    if (total !== order.amount) {
      throw new Error(`the checkout lines add up to ${total} instead of ${order.amount}`);
    }
    const quoted = (order.terms as unknown as OrderTerms).quote;
    const meterLines =
      order.kind === "subscription" && quoted.kind === "subscription"
        ? await meterCheckoutLines(deps, client, connection.id, order, {
            currency: order.currency,
            months: quoted.months,
            discountPercent: quoted.discountPercent,
          })
        : [];
    const meterAmount = meterLines.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0);
    if (meterAmount > 0) {
      await deps.db
        .update(orders)
        .set({ terms: { ...order.terms, meterAmount } })
        .where(eq(orders.id, order.id));
    }
    const session = await client.createCheckoutSession(
      meterLines.length === 0 ? params : { ...params, line_items: [...lines, ...meterLines] },
      order.id,
    );
    await deps.db
      .update(orders)
      .set({ stripeCheckoutSessionId: session.id, updatedAt: deps.now() })
      .where(and(eq(orders.id, order.id), isNull(orders.stripeCheckoutSessionId)));
    return { orderId: order.id, url: session.url, expiresAt: new Date(session.expires_at * 1000).toISOString() };
  } catch (error) {
    if (!(error instanceof StripeApiError && error.status === 409)) {
      await failOrder(deps, buyer, order);
    }
    throw stripeFailure(error);
  }
}

async function licensePlanOf(db: Db, scope: StoreScope, licenseId: string | undefined) {
  if (licenseId === undefined) {
    return null;
  }
  const [license] = await db
    .select({ planId: licenses.planId })
    .from(licenses)
    .where(and(eq(licenses.vendorId, scope.vendorId), eq(licenses.mode, scope.mode), eq(licenses.id, licenseId)));
  return license?.planId ?? null;
}

export async function startCheckout(deps: Deps, request: CheckoutRequest, input: CheckoutInput) {
  const scope = await storeScopeOfHost(deps, request.hostname, request.slug, request.access.mode);
  const host = await storeHostOf(deps, request.hostname, request.access);
  assertStoreOrigin(host, request.origin);
  const buyer = await requireStoreCustomer(deps, host, request.cookieOf(host.mode));
  if (scope.resellerId) {
    await assertResellerCheckoutOpen(
      deps,
      { ...scope, resellerId: scope.resellerId },
      input.targetLicenseId === undefined ? "new" : "existing",
    );
  }
  const connection = await checkoutConnection(deps.db, scope);
  const max = await instanceSetting(deps.db, "store.checkoutsPerCustomerPerHour");
  await enforceRateLimit(deps.db, `store:checkout:${buyer.id}`, { max, seconds: 3600 }, deps.now());
  const priced = await quote(deps.db, scope, input);
  const plan = await planOf(deps.db, scope, input);
  await assertFloatingSale(deps, {
    vendorId: scope.vendorId,
    planId: plan.id,
    currentPlanId: await licensePlanOf(deps.db, scope, input.targetLicenseId),
  });
  await assertResellerPlanSale(deps, scope, {
    kind: plan.kind,
    instances: input.instances,
    targetLicenseId: input.targetLicenseId,
  });
  const names = await itemNames(deps.db, scope, priced, plan.label, buyer.locale);
  const order = await placeOrder(deps, scope, host, buyer, connection, input, priced, plan, {
    ...names,
    storeUrl: `${host.origin}${host.prefix}/${request.slug}`,
  });
  return openSession(deps, buyer, connection, order);
}
