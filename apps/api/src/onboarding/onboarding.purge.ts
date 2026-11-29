import { licenses } from "@marquekey/db/licenses";
import { onboardingProgress } from "@marquekey/db/onboarding";
import { isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq, inArray } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "onboarding_test_licenses",
    order: 55,
    run: async (tx, scope) => {
      const purged = tx
        .select({ id: licenses.id })
        .from(licenses)
        .where(
          and(
            eq(licenses.vendorId, scope.vendorId),
            isPurgedMode(licenses.mode, scope),
            scope.productId === null ? undefined : eq(licenses.productId, scope.productId),
          ),
        );
      const cleared = await tx
        .update(onboardingProgress)
        .set({ testLicenseId: null })
        .where(and(eq(onboardingProgress.vendorId, scope.vendorId), inArray(onboardingProgress.testLicenseId, purged)))
        .returning({ id: onboardingProgress.id });
      return cleared.length;
    },
  },
];
