import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections, stripeCustomers } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { issuerStatesOf } from "../enterprise/resellers/resellers.issuers.ts";
import { acceptResellerRequest } from "../enterprise/resellers/resellers.server.ts";
import type { ResellerRow } from "../enterprise/resellers/resellers.service.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { connectionClient, stripeFailure } from "../stripe-connections/stripe-connections.service.ts";
import { LIVE_SUBSCRIPTION_STATUSES } from "../subscriptions/subscriptions.service.ts";
import { revocationReachOf } from "../trust/trust.resellers.ts";
import {
  assertPortalEnabled,
  limitPortalChanges,
  type PortalBuyer,
  type PortalRequest,
  portalBuyer,
} from "./portal.service.ts";

function resellerNotFound() {
  return new AppError("not_found", defineMessage("reseller not found"));
}

async function resellersOfBuyer(deps: Deps, portal: PortalBuyer) {
  const customerIds = portal.contacts.map((contact) => contact.customerId);
  if (portal.host.resellerId !== null || customerIds.length === 0) {
    return [];
  }
  return deps.db
    .selectDistinct({
      reseller: resellers,
      customerId: orders.customerId,
      product: { id: products.id, slug: products.slug, name: products.name },
      planName: plans.name,
      portalEnabled: storeSettings.portalEnabled,
    })
    .from(resellers)
    .innerJoin(
      orders,
      and(
        eq(orders.vendorId, resellers.vendorId),
        eq(orders.mode, resellers.mode),
        eq(orders.soldResellerId, resellers.id),
      ),
    )
    .innerJoin(
      products,
      and(eq(products.vendorId, resellers.vendorId), eq(products.id, resellers.productId), isNull(products.archivedAt)),
    )
    .innerJoin(
      storeSettings,
      and(
        eq(storeSettings.vendorId, resellers.vendorId),
        eq(storeSettings.productId, resellers.productId),
        eq(storeSettings.mode, resellers.mode),
      ),
    )
    .leftJoin(plans, and(eq(plans.vendorId, resellers.vendorId), eq(plans.id, resellers.planId)))
    .where(
      and(
        eq(resellers.vendorId, portal.host.vendorId),
        eq(resellers.mode, portal.host.mode),
        inArray(orders.customerId, customerIds),
        portal.host.productId === null ? undefined : eq(resellers.productId, portal.host.productId),
        or(eq(storeSettings.storeEnabled, true), eq(storeSettings.portalEnabled, true)),
      ),
    );
}

async function subscriptionOf(deps: Deps, reseller: ResellerRow) {
  const rows = await deps.db
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.vendorId, reseller.vendorId),
        eq(subscriptions.mode, reseller.mode),
        eq(subscriptions.resellerId, reseller.id),
        eq(subscriptions.kind, "reseller"),
      ),
    )
    .orderBy(desc(subscriptions.createdAt));
  return rows.find((row) => LIVE_SUBSCRIPTION_STATUSES.includes(row.status)) ?? rows[0] ?? null;
}

function isManagerOf(portal: PortalBuyer, customerId: string) {
  return portal.contacts.some((contact) => contact.customerId === customerId && contact.portalRole === "manager");
}

export async function listPortalResellers(deps: Deps, request: PortalRequest) {
  const portal = await portalBuyer(deps, request);
  const rows = (await resellersOfBuyer(deps, portal)).filter((row) => row.portalEnabled);
  const issuers = await issuerStatesOf(
    deps.db,
    rows.map((row) => row.reseller),
  );
  const data = [];
  for (const { reseller, product, planName, customerId } of rows) {
    const isManager = isManagerOf(portal, customerId);
    const own = issuers.filter((issuer) => issuer.resellerId === reseller.id);
    const issuer = own.find((row) => row.status === "active") ?? own[0];
    const subscription = await subscriptionOf(deps, reseller);
    const isServer = reseller.topology === "server";
    data.push({
      id: reseller.id,
      name: reseller.name,
      topology: reseller.topology,
      status: reseller.status,
      product,
      planName,
      certificate: issuer ? { kid: issuer.kid, status: issuer.status, exp: issuer.exp?.toISOString() ?? null } : null,
      subscription: subscription && {
        status: subscription.status,
        currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      },
      cutoffAt: isServer && issuer ? (revocationReachOf(issuer)?.toISOString() ?? null) : null,
      canUploadRequest:
        isManager && isServer && (reseller.status === "active" || reseller.status === "pending_certificate"),
      canManageBilling: isManager && subscription !== null && LIVE_SUBSCRIPTION_STATUSES.includes(subscription.status),
    });
  }
  return { data };
}

async function ownResellerOf(deps: Deps, request: PortalRequest, id: string) {
  const portal = await portalBuyer(deps, request);
  const own = (await resellersOfBuyer(deps, portal)).find((row) => row.reseller.id === id);
  if (!own) {
    throw resellerNotFound();
  }
  assertPortalEnabled(own);
  if (!isManagerOf(portal, own.customerId)) {
    throw new AppError("portal_forbidden", defineMessage("your contact cannot manage this reseller"));
  }
  await limitPortalChanges(deps, portal.buyer);
  return { portal, own };
}

export async function uploadPortalResellerRequest(deps: Deps, request: PortalRequest, id: string, token: string) {
  const { portal, own } = await ownResellerOf(deps, request, id);
  const { issuer } = await acceptResellerRequest(deps, own.reseller, token, {
    type: "store_customer",
    id: portal.buyer.id,
  });
  return { kid: issuer.kid, status: issuer.status, exp: issuer.exp };
}

export async function openResellerBilling(deps: Deps, request: PortalRequest, id: string) {
  const { portal, own } = await ownResellerOf(deps, request, id);
  const subscription = await subscriptionOf(deps, own.reseller);
  if (!subscription) {
    throw new AppError("invalid_transition", defineMessage("this reseller has no billing to manage"));
  }
  const [row] = await deps.db
    .select({ connection: stripeConnections, stripeCustomerId: stripeCustomers.stripeCustomerId })
    .from(stripeConnections)
    .innerJoin(
      stripeCustomers,
      and(
        eq(stripeCustomers.vendorId, stripeConnections.vendorId),
        eq(stripeCustomers.mode, stripeConnections.mode),
        eq(stripeCustomers.stripeConnectionId, stripeConnections.id),
        eq(stripeCustomers.customerId, own.customerId),
      ),
    )
    .where(
      and(
        eq(stripeConnections.vendorId, subscription.vendorId),
        eq(stripeConnections.mode, subscription.mode),
        eq(stripeConnections.id, subscription.stripeConnectionId),
      ),
    );
  if (row?.connection.status !== "active") {
    throw new AppError("invalid_transition", defineMessage("this reseller has no billing to manage"));
  }
  const client = await connectionClient(deps, row.connection);
  const session = await client
    .createBillingPortalSession({
      customer: row.stripeCustomerId,
      return_url: `${portal.host.origin}${portal.host.landing}/resellers`,
      configuration: row.connection.billingPortalConfigurationId ?? undefined,
    })
    .catch((error: unknown) => {
      throw stripeFailure(error);
    });
  return { url: session.url };
}
