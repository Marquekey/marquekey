import { isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { simulatorRuns } from "@marquekey/db/simulator";
import { and, eq, inArray } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "simulatorRuns",
    order: 14,
    run: async (tx, scope, limit) => {
      const rows = await tx
        .select({ id: simulatorRuns.id })
        .from(simulatorRuns)
        .where(
          and(
            eq(simulatorRuns.vendorId, scope.vendorId),
            isPurgedMode(simulatorRuns.mode, scope),
            scope.productId === null ? undefined : eq(simulatorRuns.productId, scope.productId),
          ),
        )
        .limit(limit);
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) {
        return 0;
      }
      await tx
        .delete(simulatorRuns)
        .where(and(eq(simulatorRuns.vendorId, scope.vendorId), inArray(simulatorRuns.id, ids)));
      return ids.length;
    },
  },
];
