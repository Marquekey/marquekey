import { airgapBatches, relays } from "@marquekey/db/enterprise/airgap";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "airgap_batches",
    order: 32,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        airgapBatches,
        airgapBatches.id,
        and(
          eq(airgapBatches.vendorId, scope.vendorId),
          isPurgedMode(airgapBatches.mode, scope),
          scope.productId === null ? undefined : eq(airgapBatches.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "relays",
    order: 33,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        relays,
        relays.id,
        and(
          eq(relays.vendorId, scope.vendorId),
          isPurgedMode(relays.mode, scope),
          scope.productId === null ? undefined : eq(relays.productId, scope.productId),
        ),
        limit,
      ),
  },
];
