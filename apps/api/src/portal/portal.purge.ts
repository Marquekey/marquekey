import { portalOfflineUploads } from "@marquekey/db/portal";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "portal_offline_uploads",
    order: 31,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        portalOfflineUploads,
        portalOfflineUploads.id,
        and(
          eq(portalOfflineUploads.vendorId, scope.vendorId),
          isPurgedMode(portalOfflineUploads.mode, scope),
          scope.productId === null ? undefined : eq(portalOfflineUploads.productId, scope.productId),
        ),
        limit,
      ),
  },
];
