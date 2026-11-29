import { type StripeCancelReason, stripeCancellations, subscriptions } from "@marquekey/db/subscriptions";
import { and, eq, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Actor, Tx } from "../infra/context.ts";
import { liveSubscriptionsOfLicense } from "../license-commercial/license-commercial.service.ts";

export const STRIPE_CANCEL_CHANNEL = "stripe_cancellations";

export interface StripeCancel {
  vendorId: string;
  productId: string;
  mode: string;
  stripeConnectionId: string;
  stripeSubscriptionId: string;
  licenseId: string | null;
  orderId: string | null;
  reason: StripeCancelReason;
  resellerId: string | null;
}

export async function requestStripeCancel(tx: Tx, actor: Actor, cancel: StripeCancel, at: Date) {
  const { resellerId, ...queue } = cancel;
  const [queued] = await tx
    .insert(stripeCancellations)
    .values({ ...queue, createdAt: at })
    .onConflictDoNothing({ target: stripeCancellations.stripeSubscriptionId })
    .returning({ id: stripeCancellations.stripeSubscriptionId });
  if (!queued) {
    return;
  }
  const [local] = await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.vendorId, cancel.vendorId),
        eq(subscriptions.mode, cancel.mode),
        eq(subscriptions.stripeSubscriptionId, cancel.stripeSubscriptionId),
      ),
    );
  await recordEvent(tx, actor, {
    action: "subscription.cancel_requested",
    vendorId: cancel.vendorId,
    productId: cancel.productId,
    mode: cancel.mode,
    licenseId: cancel.licenseId,
    resellerId,
    at,
    data: {
      subscriptionId: local?.id ?? null,
      stripeSubscriptionId: cancel.stripeSubscriptionId,
      atPeriodEnd: false,
      reason: cancel.reason,
      orderId: cancel.orderId,
    },
  });
  await tx.execute(sql`select pg_notify(${STRIPE_CANCEL_CHANNEL}, '')`);
}

export async function cancelLiveSubscriptionsOfLicense(
  tx: Tx,
  actor: Actor,
  license: { vendorId: string; productId: string; mode: string; id: string },
  at: Date,
) {
  const live = await liveSubscriptionsOfLicense(tx, license);
  for (const row of live) {
    await requestStripeCancel(
      tx,
      actor,
      {
        vendorId: row.vendorId,
        productId: row.productId,
        mode: row.mode,
        stripeConnectionId: row.stripeConnectionId,
        stripeSubscriptionId: row.stripeSubscriptionId,
        licenseId: row.licenseId,
        orderId: null,
        reason: "license_revoked",
        resellerId: row.resellerId,
      },
      at,
    );
  }
}
