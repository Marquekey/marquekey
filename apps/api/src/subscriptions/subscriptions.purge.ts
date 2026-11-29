import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { stripeCancellations, subscriptions } from "@marquekey/db/subscriptions";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "subscriptions",
    order: 36,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        subscriptions,
        subscriptions.id,
        and(
          eq(subscriptions.vendorId, scope.vendorId),
          isPurgedMode(subscriptions.mode, scope),
          scope.productId === null ? undefined : eq(subscriptions.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "stripe_cancellations",
    order: 34,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        stripeCancellations,
        stripeCancellations.stripeSubscriptionId,
        and(
          eq(stripeCancellations.vendorId, scope.vendorId),
          isPurgedMode(stripeCancellations.mode, scope),
          scope.productId === null ? undefined : eq(stripeCancellations.productId, scope.productId),
        ),
        limit,
      ),
  },
];
