import { paymentLinks } from "@marquekey/db/payment-links";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "payment_links",
    order: 33,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        paymentLinks,
        paymentLinks.id,
        and(
          eq(paymentLinks.vendorId, scope.vendorId),
          isPurgedMode(paymentLinks.mode, scope),
          scope.productId === null ? undefined : eq(paymentLinks.productId, scope.productId),
        ),
        limit,
      ),
  },
];
