import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { storeSettings } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addMinutes } from "@marquekey/platform/time";
import { and, eq, isNull, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertFloatingSale } from "../enterprise/floating-pool/floating-pool.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Actor, Deps } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { canonicalJson } from "../infra/json.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import { hasLiveSubscription } from "../license-commercial/license-commercial.service.ts";
import type { StoreScope } from "../prices/prices.scope.ts";
import { storeConfig } from "../prices/prices.scope.ts";
import { buyableMapping, purchaseToken, withPurchaseToken } from "../provider-purchases/provider-purchases.service.ts";
import { storeScopeOfHost } from "../store/store.quote.ts";
import { companyOfBuyer } from "../store-accounts/store-accounts.service.ts";
import {
  assertStoreOrigin,
  requireStoreCustomer,
  type StoreCustomerRow,
  type StoreHost,
  storeHostOf,
} from "../store-accounts/store-accounts.session.ts";
import { type CheckoutRequest, releasePending } from "./orders.checkout.ts";

export interface ProviderCheckoutInput {
  mappingId: string;
  targetLicenseId?: string | undefined;
  instance?: string | undefined;
  customerId?: string | undefined;
  companyName?: string | undefined;
}

interface ProviderOrderTerms {
  request: Record<string, unknown>;
  provider: { mappingId: string };
  checkout: { expiresAt: string };
}

type MappingRow = NonNullable<Awaited<ReturnType<typeof buyableMapping>>>;

async function assertStripeOff(deps: Deps, scope: StoreScope) {
  const [settings] = await deps.db
    .select({ checkoutEnabled: storeSettings.checkoutEnabled })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  if (!settings || settings.checkoutEnabled) {
    throw new AppError("stripe_checkout_active", defineMessage("Stripe checkout sells this product in this mode"));
  }
}

async function assertTarget(
  tx: Tx,
  scope: StoreScope,
  host: StoreHost,
  actor: Actor,
  licenseId: string,
  customerId: string,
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
        eq(licenses.id, licenseId),
        eq(licenses.customerId, customerId),
        host.resellerId === null ? isNull(licenses.resellerId) : eq(licenses.resellerId, host.resellerId),
      ),
    )
    .for("update");
  if (!license) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
  if (license.status !== "active") {
    throw new AppError("invalid_transition", defineMessage("only an active license can be bought again"));
  }
  if (await hasLiveSubscription(tx, license)) {
    throw new AppError("subscription_active", defineMessage("this license already has a live subscription"));
  }
  await releasePending(tx, scope, license.id, actor, now);
}

async function companyOf(tx: Tx, scope: StoreScope, input: ProviderCheckoutInput) {
  if (input.targetLicenseId === undefined || input.customerId !== undefined || input.companyName !== undefined) {
    return input;
  }
  const [license] = await tx
    .select({ customerId: licenses.customerId })
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, scope.vendorId),
        eq(licenses.productId, scope.productId),
        eq(licenses.mode, scope.mode),
        eq(licenses.id, input.targetLicenseId),
      ),
    );
  return license ? { customerId: license.customerId } : input;
}

async function placeProviderOrder(
  deps: Deps,
  scope: StoreScope,
  host: StoreHost,
  buyer: StoreCustomerRow,
  mapping: MappingRow,
  input: ProviderCheckoutInput,
): Promise<string> {
  const request = {
    mappingId: mapping.id,
    targetLicenseId: input.targetLicenseId ?? null,
    instance: input.instance ?? null,
    customerId: input.customerId ?? null,
    companyName: input.companyName ?? null,
  };
  const fingerprint = canonicalJson(request);
  const actor: Actor = { type: "store_customer", id: buyer.id };
  const ttl = await vendorSetting(deps.db, scope.vendorId, "store.checkoutSessionTtlMinutes");
  const currency = (await storeConfig(deps.db, scope)).currency;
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
          eq(orders.providerId, mapping.providerId),
        ),
      );
    const same = pending.find((order) => {
      const terms = order.terms as unknown as ProviderOrderTerms;
      return new Date(terms.checkout.expiresAt) > now && canonicalJson(terms.request) === fingerprint;
    });
    if (same) {
      return same.id;
    }
    const company = await companyOf(tx, scope, input);
    const customerId = await companyOfBuyer(tx, deps, host, buyer, company);
    if (input.targetLicenseId !== undefined) {
      await assertTarget(tx, scope, host, actor, input.targetLicenseId, customerId, now);
    }
    const id = newId("ord_", now);
    const terms: ProviderOrderTerms = {
      request,
      provider: { mappingId: mapping.id },
      checkout: { expiresAt: addMinutes(now, ttl).toISOString() },
    };
    const [order] = await tx
      .insert(orders)
      .values({
        id,
        vendorId: scope.vendorId,
        productId: scope.productId,
        mode: scope.mode,
        kind: mapping.perpetual ? "perpetual" : "subscription",
        storeCustomerId: buyer.id,
        customerId,
        licenseId: input.targetLicenseId ?? null,
        terms: terms as unknown as Record<string, unknown>,
        amount: 0,
        currency,
        status: "pending",
        providerId: mapping.providerId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: orders.id, customerId: orders.customerId, licenseId: orders.licenseId })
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
      vendorId: scope.vendorId,
      productId: scope.productId,
      mode: scope.mode,
      customerId: order.customerId,
      licenseId: order.licenseId,
      resellerId: null,
      at: now,
      data: {
        orderId: order.id,
        kind: mapping.perpetual ? "perpetual" : "subscription",
        providerId: mapping.providerId,
      },
    });
    return order.id;
  });
}

export async function startProviderCheckout(
  deps: Deps,
  request: CheckoutRequest & { ip: string },
  input: ProviderCheckoutInput,
) {
  const scope = await storeScopeOfHost(deps, request.hostname, request.slug, request.access.mode);
  const host = await storeHostOf(deps, request.hostname, request.access);
  assertStoreOrigin(host, request.origin);
  if (host.resellerId !== null) {
    throw new AppError("reseller_checkout_closed", defineMessage("this store does not take new purchases right now"));
  }
  await assertStripeOff(deps, scope);
  const mapping = await buyableMapping(deps.db, scope, input.mappingId);
  if (!mapping?.checkoutUrl) {
    throw new AppError("not_sold_in_store", defineMessage("this plan or feature is not sold in the store"));
  }
  if (input.targetLicenseId === undefined) {
    await assertFloatingSale(deps, { vendorId: scope.vendorId, planId: mapping.planId });
  }
  const max = await instanceSetting(deps.db, "store.checkoutsPerCustomerPerHour");
  const now = deps.now();
  if (input.targetLicenseId === undefined && input.instance === undefined) {
    await enforceRateLimit(
      deps.db,
      `store:provider-checkout:ip:${rateLimitAddress(request.ip)}`,
      { max, seconds: 3600 },
      now,
    );
    return { orderId: null, url: mapping.checkoutUrl };
  }
  const buyer = await requireStoreCustomer(deps, host, request.cookieOf(host.mode));
  await enforceRateLimit(deps.db, `store:provider-checkout:${buyer.id}`, { max, seconds: 3600 }, now);
  const orderId = await placeProviderOrder(deps, scope, host, buyer, mapping, input);
  return {
    orderId,
    url: withPurchaseToken(mapping.providerKind, mapping.checkoutUrl, purchaseToken(deps.config, orderId)),
  };
}
