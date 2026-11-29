import { events } from "@marquekey/db/events";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { webhookDeliveries } from "@marquekey/db/webhooks";
import { and, eq, inArray } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "webhook_deliveries",
    order: 10,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        webhookDeliveries,
        webhookDeliveries.id,
        and(
          eq(webhookDeliveries.vendorId, scope.vendorId),
          isPurgedMode(webhookDeliveries.mode, scope),
          scope.productId === null
            ? undefined
            : inArray(
                webhookDeliveries.eventId,
                tx
                  .select({ id: events.id })
                  .from(events)
                  .where(
                    and(
                      eq(events.vendorId, scope.vendorId),
                      eq(events.productId, scope.productId),
                      isPurgedMode(events.mode, scope),
                    ),
                  ),
              ),
        ),
        limit,
      ),
  },
];
