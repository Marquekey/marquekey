import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { requestLogs } from "@marquekey/db/request-logs";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "requestLogs",
    order: 95,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        requestLogs,
        requestLogs.id,
        and(
          eq(requestLogs.vendorId, scope.vendorId),
          isPurgedMode(requestLogs.mode, scope),
          scope.productId === null ? undefined : eq(requestLogs.productId, scope.productId),
        ),
        limit,
      ),
  },
];
