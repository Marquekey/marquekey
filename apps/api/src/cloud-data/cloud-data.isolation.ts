import { makeDataExport, makeDataImport } from "@marquekey/db/testing/cloud-data.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  const { userId } = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  await makeDataExport(ctx, { requestedBy: userId });
  await makeDataImport(ctx, { createdBy: userId, status: "ready" });
}
