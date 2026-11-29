import { activations, offlineRequests } from "@marquekey/db/activations";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "offline_requests",
    order: 32,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        offlineRequests,
        offlineRequests.id,
        and(
          eq(offlineRequests.vendorId, scope.vendorId),
          isPurgedMode(offlineRequests.mode, scope),
          scope.productId === null ? undefined : eq(offlineRequests.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "activations",
    order: 40,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        activations,
        activations.id,
        and(
          eq(activations.vendorId, scope.vendorId),
          isPurgedMode(activations.mode, scope),
          scope.productId === null ? undefined : eq(activations.productId, scope.productId),
        ),
        limit,
      ),
  },
];
