import type { Tx } from "@marquekey/db";
import { storePlans } from "@marquekey/db/store-pricing";
import { stripeConnections, stripeCustomers } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addMinutes } from "@marquekey/platform/time";
import { and, desc, eq, inArray } from "drizzle-orm";
import { assertCheckoutAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import { assertResellerCheckoutOpen } from "../enterprise/resellers/resellers.brand.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import { hasLiveSubscription } from "../license-commercial/license-commercial.service.ts";
import { overridesFor } from "../licenses/licenses.terms.ts";
import {
  type CheckoutInput,
  checkoutConnection,
  type ExtensionTerms,
  insertLicenseOrder,
  itemNames,
  type OrderTerms,
  openSession,
  planOf,
  type Quote,
  requestOf,
} from "../orders/orders.checkout.ts";
import type { StoreScope } from "../prices/prices.scope.ts";
import { providerBillingUrl } from "../providers/providers.portal.ts";
import { quote, quoteSupport } from "../store/store.quote.ts";
import { connectionClient, stripeFailure } from "../stripe-connections/stripe-connections.service.ts";
import { LIVE_SUBSCRIPTION_STATUSES } from "../subscriptions/subscriptions.service.ts";
import { addonLines, offlineCheck } from "./portal.change.ts";
import {
  limitPortalChanges,
  managedLicense,
  offeredLimitAddons,
  type PortalRequest,
  portalBuyer,
  storeScopeOf,
} from "./portal.service.ts";

type Managed = Awaited<ReturnType<typeof managedLicense>>;

export interface ExtensionInput {
  instances: number;
  addons: { addonId: string; units: number }[];
}

function siteOf(managed: Managed) {
  return `${managed.host.origin}${managed.host.landing}`;
}

function billingReturnOf(managed: Managed) {
  const slug = managed.row.product.slug;
  return managed.host.isPortal ? `${siteOf(managed)}/${slug}` : `${siteOf(managed)}/licenses`;
}

function checkoutReturnOf(managed: Managed, orderId: string) {
  const { product, license } = managed.row;
  if (managed.host.isPortal) {
    const page = `${siteOf(managed)}/${product.slug}/licenses/${license.id}`;
    return { successUrl: page, cancelUrl: page };
  }
  return {
    successUrl: `${siteOf(managed)}/${product.slug}/orders/${orderId}`,
    cancelUrl: `${siteOf(managed)}/licenses`,
  };
}

function notAvailable() {
  return new AppError("invalid_transition", defineMessage("this license cannot be extended or get support here"));
}

export async function listPortalInvoices(deps: Deps, request: PortalRequest) {
  const portal = await portalBuyer(deps, request);
  const customerIds = portal.contacts.map((contact) => contact.customerId);
  if (customerIds.length === 0) {
    return { data: [] };
  }
  const accounts = await deps.db
    .select({ stripeCustomerId: stripeCustomers.stripeCustomerId, connection: stripeConnections })
    .from(stripeCustomers)
    .innerJoin(
      stripeConnections,
      and(
        eq(stripeConnections.vendorId, stripeCustomers.vendorId),
        eq(stripeConnections.mode, stripeCustomers.mode),
        eq(stripeConnections.id, stripeCustomers.stripeConnectionId),
      ),
    )
    .where(
      and(
        eq(stripeCustomers.vendorId, portal.host.vendorId),
        eq(stripeCustomers.mode, portal.host.mode),
        inArray(stripeCustomers.customerId, customerIds),
        eq(stripeConnections.status, "active"),
        resellerMatches(stripeConnections.resellerId, portal.host),
      ),
    );
  const max = await instanceSetting(deps.db, "portal.invoiceListsPerCustomerPerHour");
  await enforceRateLimit(deps.db, `portal:invoices:${portal.buyer.id}`, { max, seconds: 3600 }, deps.now());
  const limit = await instanceSetting(deps.db, "portal.invoicesListed");
  const data = [];
  for (const account of accounts) {
    const client = await connectionClient(deps, account.connection);
    const invoices = await client.listCustomerInvoices(account.stripeCustomerId, limit).catch((error: unknown) => {
      throw stripeFailure(error);
    });
    for (const invoice of invoices.filter((entry) => entry.status !== "draft")) {
      data.push({
        id: invoice.id,
        number: invoice.number,
        status: invoice.status,
        amount: invoice.status === "paid" ? invoice.amount_paid : invoice.amount_due,
        currency: invoice.currency,
        createdAt: new Date(invoice.created * 1000).toISOString(),
        hostedUrl: invoice.hosted_invoice_url,
        pdfUrl: invoice.invoice_pdf,
      });
    }
  }
  return { data: data.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)) };
}

export async function openBillingPortal(deps: Deps, request: PortalRequest, licenseId: string) {
  const managed = await managedLicense(deps, request, licenseId);
  const license = managed.row.license;
  if (managed.row.commercial.channel === "provider") {
    const url = await providerBillingUrl(deps, license);
    if (url === null) {
      throw new AppError("invalid_transition", defineMessage("this license has no billing to manage"));
    }
    return { url };
  }
  const rows = await deps.db
    .select({
      subscription: subscriptions,
      connection: stripeConnections,
      stripeCustomerId: stripeCustomers.stripeCustomerId,
    })
    .from(subscriptions)
    .innerJoin(
      stripeConnections,
      and(
        eq(stripeConnections.vendorId, subscriptions.vendorId),
        eq(stripeConnections.mode, subscriptions.mode),
        eq(stripeConnections.id, subscriptions.stripeConnectionId),
      ),
    )
    .innerJoin(
      stripeCustomers,
      and(
        eq(stripeCustomers.vendorId, subscriptions.vendorId),
        eq(stripeCustomers.mode, subscriptions.mode),
        eq(stripeCustomers.stripeConnectionId, subscriptions.stripeConnectionId),
        eq(stripeCustomers.customerId, license.customerId),
      ),
    )
    .where(
      and(
        eq(subscriptions.vendorId, license.vendorId),
        eq(subscriptions.productId, license.productId),
        eq(subscriptions.mode, license.mode),
        eq(subscriptions.licenseId, license.id),
      ),
    )
    .orderBy(desc(subscriptions.createdAt));
  const chosen = rows.find((row) => LIVE_SUBSCRIPTION_STATUSES.includes(row.subscription.status)) ?? rows[0];
  if (chosen?.connection.status !== "active") {
    throw new AppError("invalid_transition", defineMessage("this license has no billing to manage"));
  }
  await limitPortalChanges(deps, managed.buyer);
  const client = await connectionClient(deps, chosen.connection);
  const session = await client
    .createBillingPortalSession({
      customer: chosen.stripeCustomerId,
      return_url: billingReturnOf(managed),
      configuration: chosen.connection.billingPortalConfigurationId ?? undefined,
    })
    .catch((error: unknown) => {
      throw stripeFailure(error);
    });
  return { url: session.url };
}

function assertPerpetualOfStore(managed: Managed) {
  const { license, commercial } = managed.row;
  if (license.term !== "perpetual" || license.status !== "active" || commercial.channel !== "store") {
    throw notAvailable();
  }
}

async function presetLabels(deps: Deps, scope: StoreScope, storePlanId: string | null) {
  if (storePlanId === null) {
    return {};
  }
  const [row] = await deps.db
    .select({ labels: storePlans.nameLabels })
    .from(storePlans)
    .where(
      and(
        eq(storePlans.vendorId, scope.vendorId),
        eq(storePlans.productId, scope.productId),
        eq(storePlans.mode, scope.mode),
        eq(storePlans.id, storePlanId),
      ),
    );
  return row?.labels ?? {};
}

async function placeAndOpen(
  deps: Deps,
  managed: Managed,
  order: {
    kind: "subscription" | "support" | "perpetual_extension";
    priced: Quote;
    request: Record<string, unknown>;
    extension?: ExtensionTerms;
  },
) {
  const scope = storeScopeOf(managed.row);
  const { license, commercial } = managed.row;
  if (scope.resellerId) {
    await assertResellerCheckoutOpen(deps, { ...scope, resellerId: scope.resellerId }, "existing");
  }
  const connection = await checkoutConnection(deps.db, scope);
  const names = await itemNames(
    deps.db,
    scope,
    order.priced,
    await presetLabels(deps, scope, commercial.storePlanId),
    managed.buyer.locale,
  );
  const ttl = await vendorSetting(deps.db, scope.vendorId, "store.checkoutSessionTtlMinutes");
  const row = await deps.db.transaction(async (tx: Tx) => {
    const now = deps.now();
    if (order.kind !== "perpetual_extension" && (await hasLiveSubscription(tx, license))) {
      throw new AppError("subscription_active", defineMessage("this license already has a live subscription"));
    }
    const id = newId("ord_", now);
    const terms: OrderTerms = {
      request: order.request,
      planId: license.planId,
      quote: order.priced,
      checkout: {
        expiresAt: addMinutes(now, ttl).toISOString(),
        ...checkoutReturnOf(managed, id),
        licenseItem: names.licenseItem,
        supportItem: names.supportItem,
      },
      ...(order.extension ? { extension: order.extension } : {}),
    };
    return insertLicenseOrder(
      tx,
      scope,
      {
        id,
        kind: order.kind,
        storeCustomerId: managed.buyer.id,
        license,
        storePlanId: commercial.storePlanId,
        terms: terms as unknown as Record<string, unknown>,
        amount: order.priced.amount,
        currency: order.priced.currency,
        stripeConnectionId: connection.id,
      },
      now,
    );
  });
  return openSession(deps, managed.buyer, connection, row);
}

export async function startSupportCheckout(
  deps: Deps,
  request: PortalRequest,
  licenseId: string,
  input: { supportLevel: string },
) {
  const managed = await managedLicense(deps, request, licenseId);
  assertPerpetualOfStore(managed);
  await assertCheckoutAllowed(deps, storeScopeOf(managed.row));
  await limitPortalChanges(deps, managed.buyer);
  const priced = await quoteSupport(deps.db, storeScopeOf(managed.row), managed.row.license.planId, input.supportLevel);
  return placeAndOpen(deps, managed, {
    kind: "support",
    priced,
    request: { supportLevel: input.supportLevel, instances: 1 },
  });
}

export async function startPerpetualExtension(
  deps: Deps,
  request: PortalRequest,
  licenseId: string,
  input: ExtensionInput,
) {
  const managed = await managedLicense(deps, request, licenseId);
  assertPerpetualOfStore(managed);
  const { commercial } = managed.row;
  if (commercial.storePlanId === null) {
    throw notAvailable();
  }
  await assertCheckoutAllowed(deps, storeScopeOf(managed.row));
  await limitPortalChanges(deps, managed.buyer);
  const scope = storeScopeOf(managed.row);
  const offered = await offeredLimitAddons(deps, scope);
  const keyOf = (addonId: string) => offered.find((addon) => addon.id === addonId)?.limitKey ?? null;
  const from = {
    instances: managed.row.maxActivations ?? managed.row.plan.maxActivations,
    limits: commercial.addons.limit ?? {},
  };
  const chosen: Record<string, number> = {};
  for (const line of input.addons) {
    const key = keyOf(line.addonId);
    if (key === null) {
      throw new AppError("invalid_addon", defineMessage("this add-on is not offered for this selection"));
    }
    chosen[key] = line.units;
  }
  const to = { instances: input.instances, limits: { ...from.limits, ...chosen } };
  const keys = new Set([...Object.keys(from.limits), ...Object.keys(to.limits)]);
  const isLower =
    to.instances < from.instances || [...keys].some((key) => (to.limits[key] ?? 0) < (from.limits[key] ?? 0));
  const isSame =
    to.instances === from.instances && [...keys].every((key) => (to.limits[key] ?? 0) === (from.limits[key] ?? 0));
  if (isLower || isSame) {
    throw new AppError("invalid_quantity", defineMessage("an extension only adds instances or add-on units"));
  }
  const linesOf = (limits: Record<string, number>) =>
    Object.entries(limits).map(([key, units]) => {
      const addon = offered.find((candidate) => candidate.limitKey === key);
      if (!addon) {
        throw new AppError("invalid_addon", defineMessage("this add-on is not offered for this selection"));
      }
      return { addonId: addon.id, units };
    });
  const selection = { storePlanId: commercial.storePlanId, interval: "perpetual" as const, offline: false };
  const before = await quote(deps.db, scope, { ...selection, instances: from.instances, addons: linesOf(from.limits) });
  const after = await quote(deps.db, scope, { ...selection, instances: to.instances, addons: linesOf(to.limits) });
  const amount = after.amount - before.amount;
  if (amount <= 0) {
    throw new AppError("invalid_quantity", defineMessage("an extension only adds instances or add-on units"));
  }
  return placeAndOpen(deps, managed, {
    kind: "perpetual_extension",
    priced: { ...after, amount },
    request: { instances: input.instances, addons: linesOf(to.limits) },
    extension: { from, to },
  });
}

export async function startRenewal(deps: Deps, request: PortalRequest, licenseId: string) {
  const managed = await managedLicense(deps, request, licenseId);
  const { license, commercial } = managed.row;
  const interval = commercial.interval;
  const isRenewable = license.status === "active" && license.term === "subscription" && commercial.channel === "store";
  if (!isRenewable || interval === null) {
    throw new AppError(
      "invalid_transition",
      defineMessage("only a store subscription renews here; a trial is bought in the store"),
    );
  }
  await assertCheckoutAllowed(deps, storeScopeOf(managed.row));
  await limitPortalChanges(deps, managed.buyer);
  const scope = storeScopeOf(managed.row);
  const storePlanId = commercial.storePlanId ?? undefined;
  const plan = await planOf(deps.db, scope, { storePlanId });
  if (plan.id !== license.planId) {
    throw new AppError("invalid_terms", defineMessage("this plan is no longer sold: choose a new one in the store"));
  }
  const { lines } = await addonLines(deps, scope, undefined, commercial.addons.limit ?? {});
  const input: CheckoutInput = {
    storePlanId,
    features: storePlanId === undefined ? (await overridesFor(deps.db, license)).featuresAdd : undefined,
    interval,
    instances: license.scheduledMaxActivations ?? managed.row.maxActivations ?? managed.row.plan.maxActivations,
    addons: lines,
    supportLevel: commercial.supportLevelKey,
    offline: await offlineCheck(deps, managed, plan.id),
    targetLicenseId: license.id,
    customerId: license.customerId,
  };
  const priced = await quote(deps.db, scope, input);
  if (priced.kind !== "subscription") {
    throw new AppError("invalid_terms", defineMessage("a subscription renews as a subscription"));
  }
  return placeAndOpen(deps, managed, { kind: "subscription", priced, request: requestOf(input) });
}
