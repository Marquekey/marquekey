import { activationLinks } from "@marquekey/db/activation-links";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "activation_links",
    order: 35,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        activationLinks,
        activationLinks.id,
        and(
          eq(activationLinks.vendorId, scope.vendorId),
          isPurgedMode(activationLinks.mode, scope),
          scope.productId === null ? undefined : eq(activationLinks.productId, scope.productId),
        ),
        limit,
      ),
  },
];
