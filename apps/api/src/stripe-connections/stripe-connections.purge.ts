import { licenses } from "@marquekey/db/licenses";
import { isPurgedMode, PURGED_LICENSE_CUSTOMERS, type TestDataPurge } from "@marquekey/db/purge";
import { stripeCustomers } from "@marquekey/db/stripe";
import { and, eq, inArray, notExists } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "stripe_customers",
    order: 75,
    run: async (tx, scope, limit, memory) => {
      const remembered = memory.recall(PURGED_LICENSE_CUSTOMERS);
      if (scope.productId !== null && remembered.length === 0) {
        return 0;
      }
      const rows = await tx
        .select({ connectionId: stripeCustomers.stripeConnectionId, customerId: stripeCustomers.customerId })
        .from(stripeCustomers)
        .where(
          and(
            eq(stripeCustomers.vendorId, scope.vendorId),
            isPurgedMode(stripeCustomers.mode, scope),
            scope.productId === null
              ? undefined
              : and(
                  inArray(stripeCustomers.customerId, remembered),
                  notExists(
                    tx
                      .select({ id: licenses.id })
                      .from(licenses)
                      .where(
                        and(
                          eq(licenses.vendorId, stripeCustomers.vendorId),
                          eq(licenses.customerId, stripeCustomers.customerId),
                        ),
                      ),
                  ),
                ),
          ),
        )
        .limit(limit);
      for (const row of rows) {
        await tx
          .delete(stripeCustomers)
          .where(
            and(
              eq(stripeCustomers.vendorId, scope.vendorId),
              eq(stripeCustomers.stripeConnectionId, row.connectionId),
              eq(stripeCustomers.customerId, row.customerId),
              isPurgedMode(stripeCustomers.mode, scope),
            ),
          );
      }
      return rows.length;
    },
  },
];
