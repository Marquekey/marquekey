import { activations } from "@marquekey/db/activations";
import { EXISTING_SUBSCRIPTION_STATUSES, vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { products } from "@marquekey/db/products";
import { roots } from "@marquekey/db/trust";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import { assertCloud } from "../cloud-billing/cloud-billing.service.ts";
import { pendingActivations } from "../cloud-data/cloud-data.move.ts";
import { enterDeleting, leaveDeleting, purgeAtOf } from "../cloud-vendors/cloud-vendors.service.ts";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import {
  cancelRenewingSubscriptions,
  renewingSubscriptionsOf,
} from "../stripe-connections/stripe-connections.service.ts";
import { assertFreeVendorAvailableOnReturn } from "../vendors/vendors.service.ts";

async function subscriptionOf(db: Deps["db"] | Tx, vendorId: string) {
  const [row] = await db
    .select({
      status: vendorSubscriptions.status,
      cancelAtPeriodEnd: vendorSubscriptions.cancelAtPeriodEnd,
      currentPeriodEnd: vendorSubscriptions.currentPeriodEnd,
    })
    .from(vendorSubscriptions)
    .where(
      and(
        eq(vendorSubscriptions.vendorId, vendorId),
        inArray(vendorSubscriptions.status, [...EXISTING_SUBSCRIPTION_STATUSES]),
      ),
    );
  return row ?? null;
}

async function activeInstancesOf(db: Deps["db"] | Tx, vendorId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(activations)
    .where(and(eq(activations.vendorId, vendorId), eq(activations.mode, "live"), eq(activations.status, "active")));
  return row?.total ?? 0;
}

export async function getVendorDeletion(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  const { vendorId } = principal;
  const [vendor] = await deps.db
    .select({
      slug: vendors.slug,
      status: vendors.status,
      deletionRequestedAt: vendors.deletionRequestedAt,
      movedToUrl: vendors.movedToUrl,
      movedAt: vendors.movedAt,
    })
    .from(vendors)
    .where(eq(vendors.id, vendorId));
  if (!vendor) {
    throw new AppError("not_found", defineMessage("this vendor does not exist"));
  }
  const subscription = await subscriptionOf(deps.db, vendorId);
  const renewing = await renewingSubscriptionsOf(deps, vendorId);
  const withoutBackup = await deps.db
    .select({ productId: products.id, productName: products.name })
    .from(roots)
    .innerJoin(products, and(eq(products.vendorId, roots.vendorId), eq(products.id, roots.productId)))
    .where(
      and(
        eq(roots.vendorId, vendorId),
        eq(roots.mode, "live"),
        eq(roots.status, "active"),
        eq(roots.custody, "server"),
        isNull(roots.backupDownloadedAt),
      ),
    )
    .orderBy(asc(products.name));
  return {
    slug: vendor.slug,
    status: vendor.status,
    deletionRequestedAt: vendor.deletionRequestedAt?.toISOString() ?? null,
    purgeAt: vendor.deletionRequestedAt ? (await purgeAtOf(deps.db, vendor.deletionRequestedAt)).toISOString() : null,
    subscription: subscription && {
      status: subscription.status,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
    },
    customerSubscriptions: renewing.map(({ connection, renewing: live }) => ({
      connectionId: connection.id,
      accountId: connection.accountId,
      connectionStatus: connection.status,
      renewing: live.length,
    })),
    activeInstances: await activeInstancesOf(deps.db, vendorId),
    movedInstances: vendor.movedAt === null ? 0 : await pendingActivations(deps.db, vendorId, vendor.movedToUrl),
    rootsWithoutBackup: withoutBackup,
  };
}

export async function requestVendorDeletion(deps: Deps, principal: Principal, input: { confirm: string }) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  const { vendorId } = principal;
  const renewing = await renewingSubscriptionsOf(deps, vendorId);
  const total = renewing.reduce((sum, { renewing: live }) => sum + live.length, 0);
  if (total > 0) {
    throw new AppError(
      "stripe_in_use",
      defineMessage(
        "{count, plural, one {# subscription of your customers still renews} other {# subscriptions of your customers still renew}}; cancel them at the end of their period or disconnect Stripe",
      ),
      { count: total },
    );
  }
  const at = deps.now();
  await deps.db.transaction(async (tx) => {
    const [vendor] = await tx.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
    if (input.confirm !== vendor?.slug) {
      throw new AppError(
        "invalid_request",
        defineMessage("confirm: type {slug} to confirm"),
        {
          slug: vendor?.slug ?? "",
        },
        { setting: "confirm" },
      );
    }
    const subscription = await subscriptionOf(tx, vendorId);
    if (subscription && !subscription.cancelAtPeriodEnd) {
      throw new AppError(
        "vendor_has_subscription",
        defineMessage("cancel the subscription to your plan in Billing before deleting the vendor"),
      );
    }
    await enterDeleting(tx, vendorId, at);
    await recordEvent(tx, principalActor(principal), {
      action: "vendor.deletion_requested",
      vendorId,
      at,
      data: {
        purgeAt: (await purgeAtOf(tx, at)).toISOString(),
        activeInstances: await activeInstancesOf(tx, vendorId),
      },
    });
  });
  return getVendorDeletion(deps, principal);
}

export async function cancelVendorDeletion(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  const at = deps.now();
  await deps.db.transaction(async (tx) => {
    await assertFreeVendorAvailableOnReturn(tx, principal.userId, principal.vendorId);
    const status = await leaveDeleting(tx, principal.vendorId, at);
    await recordEvent(tx, principalActor(principal), {
      action: "vendor.deletion_canceled",
      vendorId: principal.vendorId,
      at,
      data: { status },
    });
  });
  return getVendorDeletion(deps, principal);
}

export async function cancelCustomerRenewals(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  await cancelRenewingSubscriptions(deps, principal.vendorId, principalActor(principal));
  return getVendorDeletion(deps, principal);
}
