import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePaymentLink } from "@marquekey/db/testing/payment-links.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStoreSettings } from "@marquekey/db/testing/store-settings.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  await makeStoreSettings(ctx, { paymentLinksEnabled: true });
  await ctx.sql`
    insert into store_settings (vendor_id, product_id, mode, payment_links_enabled)
    select vendor_id, product_id, mode, true from product_modes
    where vendor_id = ${ctx.tenant.vendorId} and mode = ${ctx.tenant.mode}
    on conflict (vendor_id, product_id, mode) do update set payment_links_enabled = true`;
  const silent = await ctx.sql<{ id: string }[]>`
    select c.id from customers c
    where c.vendor_id = ${ctx.tenant.vendorId} and c.mode = ${ctx.tenant.mode}
      and not exists (select 1 from contacts k where k.vendor_id = c.vendor_id and k.mode = c.mode and k.customer_id = c.id)
    order by c.id`;
  for (const { id } of silent) {
    await makeContact(ctx, { customer: { id, vendorId: ctx.tenant.vendorId, mode: ctx.tenant.mode, name: "" } });
  }
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const contact = await makeContact(ctx, { customer });
  const license = await makeLicense(ctx, {
    plan,
    customer,
    term: "fixed",
    contractEndsAt: new Date("2026-06-01T00:00:00Z"),
  });
  await makePaymentLink(ctx, {
    customer,
    contact,
    createdAt: new Date("2025-12-15T00:00:00Z"),
    expiresAt: new Date("2026-12-31T00:00:00Z"),
    quote: {
      planId: plan.id,
      licenseId: license.id,
      term: "fixed",
      interval: "P1Y",
      featuresAdd: [],
      limits: {},
      maxActivations: null,
      amount: 120000,
      currency: "usd",
      supportLevel: "community",
      description: null,
    },
  });
}
