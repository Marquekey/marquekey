import { licenseBulkOperations, licenseDocuments, licenseKeys, licenses } from "@marquekey/db/licenses";
import { deleteWhere, isPurgedMode, PURGED_LICENSE_CUSTOMERS, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq, inArray } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "license_documents",
    order: 30,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        licenseDocuments,
        licenseDocuments.jti,
        and(
          eq(licenseDocuments.vendorId, scope.vendorId),
          isPurgedMode(licenseDocuments.mode, scope),
          scope.productId === null ? undefined : eq(licenseDocuments.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "license_keys",
    order: 50,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        licenseKeys,
        licenseKeys.id,
        and(
          eq(licenseKeys.vendorId, scope.vendorId),
          isPurgedMode(licenseKeys.mode, scope),
          scope.productId === null ? undefined : eq(licenseKeys.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "licenses",
    order: 60,
    run: async (tx, scope, limit, memory) => {
      const rows = await tx
        .select({ id: licenses.id, customerId: licenses.customerId })
        .from(licenses)
        .where(
          and(
            eq(licenses.vendorId, scope.vendorId),
            isPurgedMode(licenses.mode, scope),
            scope.productId === null ? undefined : eq(licenses.productId, scope.productId),
          ),
        )
        .limit(limit);
      if (rows.length === 0) {
        return 0;
      }
      memory.remember(
        PURGED_LICENSE_CUSTOMERS,
        rows.map((row) => row.customerId),
      );
      await tx.delete(licenses).where(
        inArray(
          licenses.id,
          rows.map((row) => row.id),
        ),
      );
      return rows.length;
    },
  },
  {
    name: "license_bulk_operations",
    order: 55,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        licenseBulkOperations,
        licenseBulkOperations.id,
        and(
          eq(licenseBulkOperations.vendorId, scope.vendorId),
          isPurgedMode(licenseBulkOperations.mode, scope),
          scope.productId === null ? undefined : eq(licenseBulkOperations.productId, scope.productId),
        ),
        limit,
      ),
  },
];
