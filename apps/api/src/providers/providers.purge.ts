import { orders } from "@marquekey/db/orders";
import { paymentProviders, providerEvents, providerMappings, providerSubscriptions } from "@marquekey/db/providers";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq, inArray, isNotNull } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "provider_purchase_marks",
    order: 1,
    run: async (tx, scope) => {
      if (scope.productId === null) {
        await tx
          .update(paymentProviders)
          .set({ purgedBefore: scope.at })
          .where(and(eq(paymentProviders.vendorId, scope.vendorId), isPurgedMode(paymentProviders.mode, scope)));
        return 0;
      }
      await tx
        .update(providerMappings)
        .set({ purgedBefore: scope.at })
        .where(
          and(
            eq(providerMappings.vendorId, scope.vendorId),
            eq(providerMappings.productId, scope.productId),
            isPurgedMode(providerMappings.mode, scope),
          ),
        );
      return 0;
    },
  },
  {
    name: "provider_subscriptions",
    order: 34,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        providerSubscriptions,
        providerSubscriptions.id,
        and(
          eq(providerSubscriptions.vendorId, scope.vendorId),
          isPurgedMode(providerSubscriptions.mode, scope),
          scope.productId === null ? undefined : eq(providerSubscriptions.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "provider_events",
    order: 36,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        providerEvents,
        providerEvents.id,
        and(
          eq(providerEvents.vendorId, scope.vendorId),
          isPurgedMode(providerEvents.mode, scope),
          scope.productId === null
            ? undefined
            : inArray(
                providerEvents.purchaseRef,
                tx
                  .select({ ref: orders.externalPurchaseRef })
                  .from(orders)
                  .where(
                    and(
                      eq(orders.vendorId, scope.vendorId),
                      eq(orders.productId, scope.productId),
                      isNotNull(orders.externalPurchaseRef),
                    ),
                  ),
              ),
        ),
        limit,
      ),
  },
];
