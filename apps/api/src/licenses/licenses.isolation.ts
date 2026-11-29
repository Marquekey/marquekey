import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import {
  makeLicense,
  makeLicenseBulkOperation,
  makeLicenseKey,
  makeLicenseOverride,
} from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { selectionDigest } from "./licenses.bulk.selection.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  if (base.tenant.mode === "live") {
    await ctx.sql`
      update product_modes set went_live_at = ${"2026-01-01T00:00:00Z"}::timestamptz
      where vendor_id = ${ctx.tenant.vendorId} and mode = 'live'
        and went_live_at is null`;
  }
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  await makeContact(ctx, { customer });
  const license = await makeLicense(ctx, { plan, customer });
  await makeLicenseKey(ctx, { license });
  await makeLicenseOverride(ctx, { license });
  const suspended = await makeLicense(ctx, { plan, customer, status: "suspended", suspensionReason: "manual" });
  await makeLicenseKey(ctx, { license: suspended });
  await makeLicenseBulkOperation(ctx, {
    license,
    selection: { productId: ctx.tenant.productId, licenseIds: [license.id] },
    selectionDigest: selectionDigest([{ id: license.id, revision: 1 }]),
  });
}
