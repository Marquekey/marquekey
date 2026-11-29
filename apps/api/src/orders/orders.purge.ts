import { orders } from "@marquekey/db/orders";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "orders",
    order: 37,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        orders,
        orders.id,
        and(
          eq(orders.vendorId, scope.vendorId),
          isPurgedMode(orders.mode, scope),
          scope.productId === null ? undefined : eq(orders.productId, scope.productId),
        ),
        limit,
      ),
  },
];
