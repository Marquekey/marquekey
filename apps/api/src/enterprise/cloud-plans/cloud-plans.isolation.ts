import { makeCloudPlan, makeVendorPlan, makeVendorPlanChange } from "@marquekey/db/testing/cloud-plans.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedProduct } from "@marquekey/db/testing/seed-product";

const FIXTURE_PLAN_KEY = "isolation-plan";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  const [existing] = await ctx.sql<{ id: string }[]>`select id from cloud_plans where key = ${FIXTURE_PLAN_KEY}`;
  const planId = existing?.id ?? (await makeCloudPlan(ctx, { key: FIXTURE_PLAN_KEY })).id;
  const [assigned] = await ctx.sql`select 1 from vendor_plans where vendor_id = ${ctx.tenant.vendorId}`;
  if (!assigned) {
    await makeVendorPlan(ctx, { planId });
    await makeVendorPlanChange(ctx, { toPlanId: planId });
  }
}
