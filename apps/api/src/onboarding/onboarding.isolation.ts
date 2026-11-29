import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeFirstVerifyMetric, makeOnboardingProgress } from "@marquekey/db/testing/onboarding.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  await makeOnboardingProgress(ctx, { userId: owner.userId });
  await makeFirstVerifyMetric(ctx);
}
