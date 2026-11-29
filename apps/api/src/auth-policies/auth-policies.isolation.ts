import { authPolicies } from "@marquekey/db/auth-policies";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  await drizzle(ctx.sql)
    .insert(authPolicies)
    .values({ vendorId: ctx.tenant.vendorId, sessionMaxAgeHours: 24, sessionIdleMinutes: 120 })
    .onConflictDoNothing();
}
