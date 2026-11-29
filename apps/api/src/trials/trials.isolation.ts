import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStoreCustomer } from "@marquekey/db/testing/store-users.factory";
import {
  makeTrial,
  makeTrialAbuseSignal,
  makeTrialClaim,
  makeTrialRequest,
} from "@marquekey/db/testing/trials.factory";

const TRIAL_ENDS = new Date("2026-01-15T00:00:00.000Z");

async function trialPlansOfVendor(ctx: FixtureContext) {
  if (ctx.tenant.resellerId !== null) {
    return;
  }
  const products = await ctx.sql<{ id: string }[]>`
    select id from products where vendor_id = ${ctx.tenant.vendorId} and archived_at is null order by id`;
  for (const { id } of products) {
    if (id !== ctx.tenant.productId) {
      await makePlan({ ...ctx, tenant: { ...ctx.tenant, productId: id } }, { termDefault: "trial" });
    }
  }
}

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const plan = await makePlan(ctx, { termDefault: "trial" });
  await trialPlansOfVendor(ctx);
  const customer = await makeCustomer(ctx);
  const storeCustomer = await makeStoreCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer, term: "trial", contractEndsAt: TRIAL_ENDS });
  const trial = await makeTrial(ctx, { license, customer, storeCustomer, endsAt: TRIAL_ENDS });
  await makeTrialClaim(ctx, { trial });
  await makeTrialAbuseSignal(ctx);
  await makeTrialRequest(ctx);
}
