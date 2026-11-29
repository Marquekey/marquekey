import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { trialAbuseSignals, trialRequests, trials } from "@marquekey/db/trials";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "trials",
    order: 38,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        trials,
        trials.id,
        and(
          eq(trials.vendorId, scope.vendorId),
          isPurgedMode(trials.mode, scope),
          scope.productId === null ? undefined : eq(trials.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "trial_requests",
    order: 39,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        trialRequests,
        trialRequests.idHash,
        and(
          eq(trialRequests.vendorId, scope.vendorId),
          isPurgedMode(trialRequests.mode, scope),
          scope.productId === null ? undefined : eq(trialRequests.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "trial_abuse_signals",
    order: 39,
    run: async (tx, scope, limit) => {
      const rows = await tx
        .select({
          kind: trialAbuseSignals.kind,
          valueHash: trialAbuseSignals.valueHash,
          day: trialAbuseSignals.day,
          productId: trialAbuseSignals.productId,
          mode: trialAbuseSignals.mode,
        })
        .from(trialAbuseSignals)
        .where(
          and(
            eq(trialAbuseSignals.vendorId, scope.vendorId),
            isPurgedMode(trialAbuseSignals.mode, scope),
            scope.productId === null ? undefined : eq(trialAbuseSignals.productId, scope.productId),
          ),
        )
        .limit(limit);
      for (const row of rows) {
        await tx
          .delete(trialAbuseSignals)
          .where(
            and(
              eq(trialAbuseSignals.vendorId, scope.vendorId),
              eq(trialAbuseSignals.productId, row.productId),
              eq(trialAbuseSignals.mode, row.mode),
              eq(trialAbuseSignals.kind, row.kind),
              eq(trialAbuseSignals.valueHash, row.valueHash),
              eq(trialAbuseSignals.day, row.day),
            ),
          );
      }
      return rows.length;
    },
  },
];
