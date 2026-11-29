import { contacts, customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import {
  deleteWhere,
  isPurgedMode,
  PURGED_LICENSE_CUSTOMERS,
  type PurgeScope,
  type TestDataPurge,
} from "@marquekey/db/purge";
import { and, eq, inArray, notExists, type SQL } from "drizzle-orm";

const withoutLicenses = (tx: Parameters<TestDataPurge["run"]>[0]) =>
  notExists(
    tx
      .select({ id: licenses.id })
      .from(licenses)
      .where(and(eq(licenses.vendorId, customers.vendorId), eq(licenses.customerId, customers.id))),
  );

function customerScope(
  tx: Parameters<TestDataPurge["run"]>[0],
  scope: PurgeScope,
  remembered: string[],
): SQL | undefined {
  return and(
    eq(customers.vendorId, scope.vendorId),
    isPurgedMode(customers.mode, scope),
    scope.productId === null
      ? undefined
      : and(inArray(customers.id, remembered.length > 0 ? remembered : [""]), withoutLicenses(tx)),
  );
}

export const purges: readonly TestDataPurge[] = [
  {
    name: "contacts",
    order: 70,
    run: (tx, scope, limit, memory) =>
      deleteWhere(
        tx,
        contacts,
        contacts.id,
        and(
          eq(contacts.vendorId, scope.vendorId),
          isPurgedMode(contacts.mode, scope),
          scope.productId === null
            ? undefined
            : inArray(
                contacts.customerId,
                tx
                  .select({ id: customers.id })
                  .from(customers)
                  .where(customerScope(tx, scope, memory.recall(PURGED_LICENSE_CUSTOMERS))),
              ),
        ),
        limit,
      ),
  },
  {
    name: "customers",
    order: 80,
    run: (tx, scope, limit, memory) =>
      deleteWhere(
        tx,
        customers,
        customers.id,
        customerScope(tx, scope, memory.recall(PURGED_LICENSE_CUSTOMERS)),
        limit,
      ),
  },
];
