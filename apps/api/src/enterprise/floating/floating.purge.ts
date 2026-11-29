import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "floating_leases",
    order: 31,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        floatingLeases,
        floatingLeases.id,
        and(
          eq(floatingLeases.vendorId, scope.vendorId),
          isPurgedMode(floatingLeases.mode, scope),
          scope.productId === null ? undefined : eq(floatingLeases.productId, scope.productId),
        ),
        limit,
      ),
  },
];
