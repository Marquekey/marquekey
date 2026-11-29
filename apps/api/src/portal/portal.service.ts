import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import { customers } from "@marquekey/db/customers";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenseOverrides, licenses } from "@marquekey/db/licenses";
import type { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { addons, planStoreTerms } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeCustomers } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { and, desc, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { managedByTrialIds } from "../activations/activations.service.ts";
import { assertCheckoutAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import { contactsOf } from "../customers/customers.service.ts";
import { assertResellerCheckoutOpen } from "../enterprise/resellers/resellers.brand.ts";
import type { BaseDeps, Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { isClosedSiteVendor } from "../infra/host-routing.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting } from "../infra/settings.ts";
import { servesLicense } from "../licenses/licenses.documents.ts";
import { sendLicenseKeyAs } from "../licenses/licenses.keys.ts";
import { currentPrefixes } from "../licenses/licenses.view.ts";
import { type ChangeOrderTerms, planOf } from "../orders/orders.checkout.ts";
import { type StoreScope, storeConfig } from "../prices/prices.scope.ts";
import { providerBillingLicenses } from "../provider-purchases/provider-purchases.service.ts";
import { limitAddonViews } from "../store/store.catalog.ts";
import { instancesAddonOf, type QuoteInput, quote } from "../store/store.quote.ts";
import { linkedContacts } from "../store-accounts/store-accounts.service.ts";
import {
  assertStoreOrigin,
  requireStoreCustomer,
  type StoreAccess,
  type StoreCustomerRow,
  type StoreHost,
  storeHostOf,
  storeNotFound,
} from "../store-accounts/store-accounts.session.ts";
import { instancesCeiling } from "../store-plans/store-plans.service.ts";
import { scheduledChangesOf } from "../stripe-events/stripe-events.changes.ts";
import { LIVE_SUBSCRIPTION_STATUSES } from "../subscriptions/subscriptions.service.ts";
import { licenseTermsView } from "./portal.terms.ts";

export interface PortalRequest {
  hostname: string;
  access: StoreAccess;
  cookieOf: (mode: LiveOrTest) => string | undefined;
  origin?: string | undefined;
}

type PortalContact = Awaited<ReturnType<typeof linkedContacts>>[number];

export interface PortalBuyer {
  host: StoreHost;
  buyer: StoreCustomerRow;
  contacts: PortalContact[];
}

type SubscriptionRow = typeof subscriptions.$inferSelect;

const LICENSES_ORDER: Keyset = { sort: licenses.createdAt, id: licenses.id, direction: "desc" };
const LICENSE_NOT_FOUND = defineMessage("license not found");
const CHANGEABLE_STATUSES = new Set(["active", "trialing"]);

export async function portalBuyer(deps: BaseDeps, request: PortalRequest): Promise<PortalBuyer> {
  const host = await storeHostOf(deps, request.hostname, request.access);
  if (await isClosedSiteVendor(deps.db, host.vendorId)) {
    throw storeNotFound();
  }
  if (request.origin !== undefined) {
    assertStoreOrigin(host, request.origin);
  }
  const buyer = await requireStoreCustomer(deps, host, request.cookieOf(host.mode));
  return { host, buyer, contacts: await linkedContacts(deps.db, host, buyer.email) };
}

function visibleTo(portal: PortalBuyer): SQL | undefined {
  const customerIds = portal.contacts.map((contact) => contact.customerId);
  return and(
    eq(licenses.vendorId, portal.host.vendorId),
    eq(licenses.mode, portal.host.mode),
    inArray(licenses.customerId, customerIds.length === 0 ? [""] : customerIds),
    portal.host.productId === null ? undefined : eq(licenses.productId, portal.host.productId),
    resellerMatches(licenses.resellerId, portal.host),
    isNull(products.archivedAt),
    or(eq(storeSettings.storeEnabled, true), eq(storeSettings.portalEnabled, true)),
  );
}

function licenseRows(db: Db) {
  return db
    .select({
      license: licenses,
      product: { id: products.id, slug: products.slug, name: products.name },
      customerName: customers.name,
      plan: { name: plans.name, labels: plans.labels, maxActivations: plans.maxActivations },
      commercial: licenseCommercial,
      maxActivations: licenseOverrides.maxActivations,
      portalEnabled: storeSettings.portalEnabled,
      portalOfflineEnabled: storeSettings.portalOfflineEnabled,
      portalDownloadsEnabled: storeSettings.portalDownloadsEnabled,
      checkoutEnabled: storeSettings.checkoutEnabled,
      allowsOffline: planStoreTerms.allowsOffline,
      perpetualIncludedInstances: planStoreTerms.perpetualIncludedInstances,
    })
    .from(licenses)
    .innerJoin(products, and(eq(products.vendorId, licenses.vendorId), eq(products.id, licenses.productId)))
    .innerJoin(
      storeSettings,
      and(
        eq(storeSettings.vendorId, licenses.vendorId),
        eq(storeSettings.productId, licenses.productId),
        eq(storeSettings.mode, licenses.mode),
      ),
    )
    .innerJoin(
      customers,
      and(
        eq(customers.vendorId, licenses.vendorId),
        eq(customers.mode, licenses.mode),
        eq(customers.id, licenses.customerId),
      ),
    )
    .innerJoin(
      plans,
      and(
        eq(plans.vendorId, licenses.vendorId),
        eq(plans.productId, licenses.productId),
        eq(plans.mode, licenses.mode),
        eq(plans.id, licenses.planId),
      ),
    )
    .innerJoin(
      licenseCommercial,
      and(
        eq(licenseCommercial.vendorId, licenses.vendorId),
        eq(licenseCommercial.productId, licenses.productId),
        eq(licenseCommercial.mode, licenses.mode),
        eq(licenseCommercial.licenseId, licenses.id),
      ),
    )
    .leftJoin(
      licenseOverrides,
      and(
        eq(licenseOverrides.vendorId, licenses.vendorId),
        eq(licenseOverrides.productId, licenses.productId),
        eq(licenseOverrides.mode, licenses.mode),
        eq(licenseOverrides.licenseId, licenses.id),
      ),
    )
    .leftJoin(
      planStoreTerms,
      and(
        eq(planStoreTerms.vendorId, licenses.vendorId),
        eq(planStoreTerms.productId, licenses.productId),
        eq(planStoreTerms.mode, licenses.mode),
        eq(planStoreTerms.planId, licenses.planId),
      ),
    );
}

export type LicenseRowWith = Awaited<ReturnType<ReturnType<typeof licenseRows>["where"]>>[number];

function newestSubscription(rows: readonly SubscriptionRow[], licenseId: string, kind: "license" | "support") {
  const own = rows.filter((row) => row.licenseId === licenseId && row.kind === kind);
  return (
    own.find((row) => LIVE_SUBSCRIPTION_STATUSES.includes(row.status)) ??
    own.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ??
    null
  );
}

function subscriptionView(row: SubscriptionRow | null) {
  return row
    ? {
        status: row.status,
        currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        lastPaymentError: row.lastPaymentError,
        lastPaymentFailedAt: row.lastPaymentFailedAt?.toISOString() ?? null,
      }
    : null;
}

function licensesOf(rows: readonly LicenseRowWith[]) {
  return rows.map((row) => ({ productId: row.license.productId, id: row.license.id }));
}

function scheduledView(order: typeof orders.$inferSelect | null) {
  if (!order) {
    return null;
  }
  const change = (order.terms as unknown as ChangeOrderTerms).change;
  return {
    effectiveAt: order.effectiveAt?.toISOString() ?? "",
    instances: change.instances,
    storePlanId: change.storePlanId,
    interval: change.interval,
    supportLevel: change.supportLevel,
  };
}

function isRenewing(row: SubscriptionRow | null): boolean {
  return row !== null && CHANGEABLE_STATUSES.has(row.status) && !row.cancelAtPeriodEnd;
}

async function perpetualInstancesCap(deps: BaseDeps, row: LicenseRowWith, scope: StoreScope) {
  const [addon, config] = await Promise.all([instancesAddonOf(deps.db, scope, true), storeConfig(deps.db, scope)]);
  const extra = addon?.unitOnce == null ? 0 : addon.maxUnits;
  const ceiling = await instancesCeiling(deps.db, scope.vendorId, config);
  return Math.min(ceiling, (row.perpetualIncludedInstances ?? 1) + extra);
}

async function isQuoted(deps: BaseDeps, scope: StoreScope, input: QuoteInput) {
  try {
    await quote(deps.db, scope, input);
    return true;
  } catch (error) {
    if (error instanceof AppError) {
      return false;
    }
    throw error;
  }
}

export async function perpetualExtensionOffer(deps: BaseDeps, row: LicenseRowWith, locale: string) {
  const { commercial } = row;
  const instances = row.maxActivations ?? row.plan.maxActivations;
  const none = { instancesMax: instances, addons: [] };
  const { storePlanId } = commercial;
  const isStorePerpetual =
    row.license.term === "perpetual" && commercial.channel === "store" && row.license.resellerId === null;
  if (!isStorePerpetual || storePlanId === null) {
    return none;
  }
  const scope = storeScopeOf(row);
  const limits = commercial.addons.limit ?? {};
  const offered = await limitAddonViews(deps.db, scope, locale);
  const linesOf = (units: Record<string, number>) =>
    Object.entries(units).map(([key, value]) => {
      const addon = offered.find((candidate) => candidate.limitKey === key);
      return addon ? { addonId: addon.id, units: value } : null;
    });
  if (linesOf(limits).includes(null)) {
    return none;
  }
  const quoteOf = (count: number, units: Record<string, number>) =>
    isQuoted(deps, scope, {
      storePlanId,
      interval: "perpetual",
      offline: false,
      instances: count,
      addons: linesOf(units).filter((line) => line !== null),
    });
  const candidates = offered.flatMap(({ id, label, limitKey, unitOnce, maxUnits }) => {
    const units = limitKey === null ? 0 : (limits[limitKey] ?? 0);
    return limitKey === null || unitOnce === null || units >= maxUnits
      ? []
      : [{ key: limitKey, addon: { id, label, unitOnce, maxUnits, units } }];
  });
  const [cap, [isCurrentQuoted, isMoreQuoted, ...quoted]] = await Promise.all([
    perpetualInstancesCap(deps, row, scope),
    Promise.all([
      quoteOf(instances, limits),
      quoteOf(instances + 1, limits),
      ...candidates.map((candidate) => quoteOf(instances, { ...limits, [candidate.key]: candidate.addon.units + 1 })),
    ]),
  ]);
  if (!isCurrentQuoted) {
    return none;
  }
  return {
    instancesMax: isMoreQuoted ? Math.max(instances, cap) : instances,
    addons: candidates.flatMap((candidate, index) => (quoted[index] ? [candidate.addon] : [])),
  };
}

interface ActionState {
  isManager: boolean;
  subscription: SubscriptionRow | null;
  support: SubscriptionRow | null;
  isScheduled: boolean;
  checkoutOpen: boolean;
  isSold: boolean;
  isManagedByTrial: boolean;
  isExtendable: boolean;
  now: Date;
}

function isLive(row: SubscriptionRow | null): boolean {
  return row !== null && LIVE_SUBSCRIPTION_STATUSES.includes(row.status);
}

function actionsOf(row: LicenseRowWith, state: ActionState) {
  const { license, commercial } = row;
  const isActive = license.status === "active";
  const isStore = state.isManager && commercial.channel === "store" && isActive;
  const canCheckout = state.checkoutOpen && row.checkoutEnabled;
  const isPerpetual = license.term === "perpetual";
  const isOwnStore = isStore && license.resellerId === null;
  const renewing = { perpetual: state.support, subscription: state.subscription }[license.term as string] ?? null;
  const hasLive = isLive(state.subscription) || isLive(state.support);
  const serves = servesLicense(license, state.now);
  const offline =
    state.isManager &&
    row.portalEnabled &&
    row.portalOfflineEnabled &&
    (commercial.channel !== "store" || row.allowsOffline === true);
  return {
    canChange: isStore && !state.isScheduled && isRenewing(renewing),
    canAddSupport: isOwnStore && isPerpetual && canCheckout && !isLive(state.support),
    canExtend: isOwnStore && isPerpetual && canCheckout && commercial.storePlanId !== null && state.isExtendable,
    canRenew:
      isStore &&
      license.term === "subscription" &&
      commercial.interval !== null &&
      canCheckout &&
      state.isSold &&
      !hasLive,
    canUpgrade:
      state.isManager &&
      isActive &&
      (license.term === "trial" || (license.term === "subscription" && state.isSold)) &&
      (commercial.channel === "store" || commercial.channel === "trial") &&
      canCheckout &&
      !hasLive,
    canCreateActivationLink: state.isManager && row.portalEnabled && serves,
    canUploadOffline: offline && !state.isManagedByTrial,
    canActivateOffline: offline && !state.isManagedByTrial && serves,
    canDeactivateOffline: offline && !state.isManagedByTrial,
    canDownloadBundle: offline && serves,
  };
}

function unlessRefused<T>(error: unknown, value: T): T {
  if (error instanceof AppError) {
    return value;
  }
  throw error;
}

async function passes(check: Promise<unknown>): Promise<boolean> {
  return check.then(
    () => true,
    (error: unknown) => unlessRefused(error, false),
  );
}

function isRebuyCandidate(row: LicenseRowWith, subscription: SubscriptionRow | null) {
  const { license, commercial } = row;
  return (
    commercial.channel === "store" &&
    license.term === "subscription" &&
    license.status === "active" &&
    !isLive(subscription)
  );
}

async function isPlanSold(deps: BaseDeps, row: LicenseRowWith) {
  const storePlanId = row.commercial.storePlanId ?? undefined;
  const plan = await planOf(deps.db, storeScopeOf(row), { storePlanId }).catch((error: unknown) =>
    unlessRefused(error, null),
  );
  return plan?.id === row.license.planId;
}

async function checkoutOpenOf(deps: Deps, portal: PortalBuyer, rows: readonly LicenseRowWith[]) {
  const isVendorOpen = await passes(assertCheckoutAllowed(deps, portal.host));
  const resellers = new Map<string, boolean>();
  for (const row of rows) {
    const resellerId = row.license.resellerId;
    if (resellerId === null || resellers.has(resellerId)) {
      continue;
    }
    const scope = { ...storeScopeOf(row), resellerId };
    resellers.set(resellerId, await passes(assertResellerCheckoutOpen(deps, scope, "existing")));
  }
  return (row: LicenseRowWith) =>
    isVendorOpen && (row.license.resellerId === null || resellers.get(row.license.resellerId) === true);
}

async function licenseViews(deps: Deps, portal: PortalBuyer, rows: LicenseRowWith[]) {
  const ids = rows.map((row) => row.license.id);
  const subscriptionRows =
    ids.length === 0
      ? []
      : await deps.db
          .select()
          .from(subscriptions)
          .where(
            and(
              eq(subscriptions.vendorId, portal.host.vendorId),
              eq(subscriptions.mode, portal.host.mode),
              inArray(subscriptions.licenseId, ids),
            ),
          )
          .orderBy(desc(subscriptions.createdAt));
  const billing = await deps.db
    .select({ connectionId: stripeCustomers.stripeConnectionId, customerId: stripeCustomers.customerId })
    .from(stripeCustomers)
    .where(
      and(
        eq(stripeCustomers.vendorId, portal.host.vendorId),
        eq(stripeCustomers.mode, portal.host.mode),
        inArray(stripeCustomers.customerId, rows.map((row) => row.license.customerId).concat("")),
      ),
    );
  const providerBilling = await providerBillingLicenses(deps.db, portal.host.vendorId, portal.host.mode, ids);
  const prefixes = await currentPrefixes(deps.db, ids);
  const scheduledChanges = await scheduledChangesOf(deps.db, portal.host, licensesOf(rows));
  const managedByTrial = await managedByTrialIds(deps.db, portal.host, licensesOf(rows));
  const isCheckoutOpen = await checkoutOpenOf(deps, portal, rows);
  const now = deps.now();
  const views = [];
  for (const row of rows) {
    const { license, commercial } = row;
    const contact = portal.contacts.find((candidate) => candidate.customerId === license.customerId);
    const isManager = contact?.portalRole === "manager";
    const subscription = newestSubscription(subscriptionRows, license.id, "license");
    const support = newestSubscription(subscriptionRows, license.id, "support");
    const scheduled = scheduledChanges.get(license.id) ?? null;
    const maxActivations = row.maxActivations ?? row.plan.maxActivations;
    const mayBuy = isManager && license.status === "active" && row.checkoutEnabled && isCheckoutOpen(row);
    const extension = mayBuy ? await perpetualExtensionOffer(deps, row, portal.buyer.locale) : null;
    const isExtendable = extension !== null && (extension.instancesMax > maxActivations || extension.addons.length > 0);
    const isSold = isRebuyCandidate(row, subscription) && (await isPlanSold(deps, row));
    views.push({
      id: license.id,
      product: row.product,
      customer: { id: license.customerId, name: row.customerName },
      planName: row.plan.labels[portal.buyer.locale] ?? row.plan.name,
      storePlanId: commercial.storePlanId,
      term: license.term,
      status: license.status,
      keyPrefix: prefixes.get(license.id) ?? null,
      maxActivations,
      scheduledMaxActivations: license.scheduledMaxActivations,
      paidThroughAt: license.paidThroughAt?.toISOString() ?? null,
      contractEndsAt: license.contractEndsAt?.toISOString() ?? null,
      channel: commercial.channel,
      interval: commercial.interval,
      priceAmount: commercial.priceAmount,
      currency: commercial.currency,
      supportLevel: commercial.supportLevelKey,
      supportAmount: commercial.supportAmount,
      addons: commercial.addons.limit ?? {},
      subscription: subscriptionView(subscription),
      supportSubscription: subscriptionView(support),
      scheduledChange: scheduledView(scheduled),
      isManager,
      ...actionsOf(row, {
        isManager,
        subscription,
        support,
        isScheduled: scheduled !== null,
        checkoutOpen: isCheckoutOpen(row),
        isSold,
        isManagedByTrial: managedByTrial.has(license.id),
        isExtendable,
        now,
      }),
      canDownload: row.portalEnabled && row.portalDownloadsEnabled,
      canManageBilling:
        isManager &&
        (commercial.channel === "provider"
          ? providerBilling.has(license.id)
          : billing.some(
              (entry) =>
                entry.customerId === license.customerId &&
                (entry.connectionId === subscription?.stripeConnectionId ||
                  entry.connectionId === support?.stripeConnectionId),
            )),
    });
  }
  return views;
}

export async function listPortalLicenses(
  deps: Deps,
  request: PortalRequest,
  page: PageRequest & { product?: string | undefined },
) {
  const portal = await portalBuyer(deps, request);
  if (portal.host.isPortal && !portal.host.hasPortal) {
    assertPortalEnabled({ portalEnabled: false });
  }
  const window = await pageWindow(deps.db, page, "lic_");
  const rows = await licenseRows(deps.db)
    .where(
      and(
        visibleTo(portal),
        portal.host.isPortal ? eq(storeSettings.portalEnabled, true) : undefined,
        page.product === undefined ? undefined : eq(products.slug, page.product),
        afterPosition(window, LICENSES_ORDER),
      ),
    )
    .orderBy(...orderOf(LICENSES_ORDER))
    .limit(window.limit + 1);
  const views = await licenseViews(deps, portal, rows.slice(0, window.limit));
  return toPage(
    rows,
    window,
    (row) => ({ key: row.license.createdAt, id: row.license.id }),
    (row) => views.find((view) => view.id === row.license.id) as (typeof views)[number],
  );
}

export async function visibleLicenseRow(deps: BaseDeps, portal: PortalBuyer, licenseId: string) {
  const [row] = await licenseRows(deps.db).where(and(visibleTo(portal), eq(licenses.id, licenseId)));
  return row ?? null;
}

export async function portalLicenseRow(deps: BaseDeps, portal: PortalBuyer, licenseId: string) {
  const row = await visibleLicenseRow(deps, portal, licenseId);
  if (!row) {
    throw new AppError("not_found", LICENSE_NOT_FOUND);
  }
  if (portal.host.isPortal) {
    assertPortalEnabled(row);
  }
  return row;
}

export async function getPortalLicense(deps: Deps, request: PortalRequest, licenseId: string) {
  const portal = await portalBuyer(deps, request);
  const row = await portalLicenseRow(deps, portal, licenseId);
  const [view] = await licenseViews(deps, portal, [row]);
  if (!view) {
    throw new AppError("not_found", LICENSE_NOT_FOUND);
  }
  return { ...view, ...(await licenseTermsView(deps, row.license, portal.buyer.locale)) };
}

export function assertPortalEnabled(row: Pick<LicenseRowWith, "portalEnabled">) {
  if (!row.portalEnabled) {
    throw new AppError("portal_disabled", defineMessage("the customer portal is turned off for this product"));
  }
}

export function managerOf(portal: PortalBuyer, row: LicenseRowWith) {
  const contact = portal.contacts.find((candidate) => candidate.customerId === row.license.customerId);
  if (contact?.portalRole !== "manager") {
    throw new AppError("portal_forbidden", defineMessage("your contact cannot manage this license"));
  }
  return contact;
}

export function storeScopeOf(row: Pick<LicenseRowWith, "license">): StoreScope {
  const { license } = row;
  return {
    vendorId: license.vendorId,
    productId: license.productId,
    mode: license.mode,
    resellerId: license.resellerId,
  };
}

export async function offeredLimitAddons(deps: BaseDeps, scope: StoreScope) {
  return deps.db
    .select({ id: addons.id, limitKey: addons.limitKey })
    .from(addons)
    .where(
      and(
        eq(addons.vendorId, scope.vendorId),
        eq(addons.productId, scope.productId),
        eq(addons.mode, scope.mode),
        eq(addons.kind, "limit"),
        isNull(addons.archivedAt),
      ),
    );
}

export async function managedLicense(deps: BaseDeps, request: PortalRequest, licenseId: string) {
  const portal = await portalBuyer(deps, request);
  const row = await portalLicenseRow(deps, portal, licenseId);
  return { ...portal, row, contact: managerOf(portal, row) };
}

export async function limitPortalChanges(deps: BaseDeps, buyer: StoreCustomerRow) {
  const max = await instanceSetting(deps.db, "portal.changesPerCustomerPerHour");
  await enforceRateLimit(deps.db, `portal:change:${buyer.id}`, { max, seconds: 3600 }, deps.now());
}

export async function rotatePortalKey(deps: Deps, request: PortalRequest, licenseId: string) {
  const managed = await managedLicense(deps, request, licenseId);
  assertPortalEnabled(managed.row);
  return sendKey(deps, managed);
}

export async function sendPortalKey(deps: Deps, request: PortalRequest, licenseId: string) {
  return sendKey(deps, await managedLicense(deps, request, licenseId));
}

async function sendKey(deps: Deps, managed: Awaited<ReturnType<typeof managedLicense>>) {
  const licenseId = managed.row.license.id;
  const max = await instanceSetting(deps.db, "portal.keySendsPerCustomerPerHour");
  await enforceRateLimit(deps.db, `portal:send-key:${managed.buyer.id}`, { max, seconds: 3600 }, deps.now());
  return deps.db.transaction(async (tx) => {
    const [license] = await tx
      .select()
      .from(licenses)
      .where(
        and(
          eq(licenses.vendorId, managed.row.license.vendorId),
          eq(licenses.productId, managed.row.license.productId),
          eq(licenses.mode, managed.row.license.mode),
          eq(licenses.id, licenseId),
        ),
      )
      .for("update");
    const recipients = await contactsOf(tx, managed.row.license, managed.row.license.customerId, [
      managed.contact.contactId,
    ]);
    if (!license || recipients.length === 0) {
      throw new AppError("not_found", LICENSE_NOT_FOUND);
    }
    await sendLicenseKeyAs(tx, deps, { type: "store_customer", id: managed.buyer.id }, license, recipients);
    return { sentTo: recipients.map((contact) => contact.email) };
  });
}
