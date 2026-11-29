import { expect, test } from "bun:test";
import { onboardingProgress } from "@marquekey/db/onboarding";
import { plans } from "@marquekey/db/plans";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { and, count, eq, isNull } from "drizzle-orm";
import { resellerShops } from "../../infra/testing/reseller-shops.ts";
import { useHarness } from "../../infra/testing.ts";

const harness = useHarness("resellers_owners");
const { vendor, partner } = resellerShops(harness);

test("the webhooks of a reseller do not use up the webhook quota of the vendor", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await harness.db
    .insert(vendorSettings)
    .values({ vendorId: setup.scope.vendorId, key: "webhooks.maxPerMode", value: 2 });
  const body = { url: "https://93.184.216.34/hook", events: ["license.created"] };
  for (let index = 0; index < 2; index++) {
    const created = await harness.request(shop.admin, "POST", "/v1/webhooks", body);
    expect([created.status, created.text]).toEqual([201, created.text]);
  }
  const refusedToReseller = await harness.request(shop.admin, "POST", "/v1/webhooks", body);
  expect([refusedToReseller.status, refusedToReseller.json]).toMatchObject([409, { code: "webhook_limit_reached" }]);
  const vendorList = await harness.request(setup.owner, "GET", "/v1/webhooks");
  expect((vendorList.json as { data: unknown[] }).data).toHaveLength(0);
  const own = await harness.request(setup.owner, "POST", "/v1/webhooks", body);
  expect([own.status, own.text]).toEqual([201, own.text]);
});

test("the plans of a reseller do not use up the plan quota of the product of the vendor", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const [vendorPlans] = await harness.db
    .select({ total: count() })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, setup.scope.vendorId),
        eq(plans.productId, setup.scope.productId),
        eq(plans.mode, setup.scope.mode),
        isNull(plans.resellerId),
      ),
    );
  const limit = (vendorPlans?.total ?? 0) + 1;
  await harness.db
    .insert(instanceSettings)
    .values({ key: "plans.maxPerProduct", value: limit })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: limit } });
  try {
    const create = (principal: typeof setup.owner, slug: string) =>
      harness.request(principal, "POST", "/v1/plans", { productId: setup.scope.productId, slug, name: slug });
    const reseller = await create(shop.admin, "partner-extra");
    expect([reseller.status, reseller.text]).toEqual([201, reseller.text]);
    const own = await create(setup.owner, "vendor-extra");
    expect([own.status, own.text]).toEqual([201, own.text]);
    const over = await create(setup.owner, "vendor-over");
    expect(over.status).toBe(400);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "plans.maxPerProduct"));
  }
});

test("a plan slug or a customer reference of a reseller neither blocks the vendor nor reveals it", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const other = await partner(setup, "Initech");
  const plan = await harness.request(shop.admin, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "partner-gold",
    name: "Partner gold",
  });
  expect([plan.status, plan.text]).toEqual([201, plan.text]);
  const customer = await harness.request(shop.admin, "POST", "/v1/customers", {
    name: "Hidden client",
    externalRef: "CRM-4711",
    contacts: [],
  });
  expect([customer.status, customer.text]).toEqual([201, customer.text]);
  const vendorPlan = await harness.request(setup.owner, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "partner-gold",
    name: "Gold",
  });
  expect([vendorPlan.status, vendorPlan.text]).toEqual([201, vendorPlan.text]);
  const vendorCustomer = await harness.request(setup.owner, "POST", "/v1/customers", {
    name: "Own client",
    externalRef: "CRM-4711",
    contacts: [],
  });
  expect([vendorCustomer.status, vendorCustomer.text]).toEqual([201, vendorCustomer.text]);
  const otherCustomer = await harness.request(other.admin, "POST", "/v1/customers", {
    name: "Other client",
    externalRef: "CRM-4711",
    contacts: [],
  });
  expect([otherCustomer.status, otherCustomer.text]).toEqual([201, otherCustomer.text]);
  const again = await harness.request(shop.admin, "POST", "/v1/customers", {
    name: "Twice",
    externalRef: "CRM-4711",
    contacts: [],
  });
  expect([again.status, again.json]).toMatchObject([409, { code: "customer_exists" }]);
  const twice = await harness.request(setup.owner, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "partner-gold",
    name: "Gold again",
  });
  expect([twice.status, twice.json]).toMatchObject([409, { code: "plan_exists" }]);
});

test("the onboarding of the vendor skips the plans of a reseller with the same slug", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const reseller = await harness.request(shop.admin, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "pro",
    name: "Partner pro",
  });
  expect([reseller.status, reseller.text]).toEqual([201, reseller.text]);
  const started = await harness.request(setup.owner, "POST", "/v1/onboarding/steps/product", {
    name: "Onboarding product",
    slug: "onboarding-product",
  });
  expect([started.status, started.text]).toEqual([200, started.text]);
  await harness.db
    .update(plans)
    .set({ archivedAt: harness.clock.now() })
    .where(
      and(
        eq(plans.vendorId, setup.scope.vendorId),
        eq(plans.productId, setup.scope.productId),
        isNull(plans.resellerId),
      ),
    );
  await harness.db
    .update(onboardingProgress)
    .set({ productId: setup.scope.productId, step: "plans" })
    .where(eq(onboardingProgress.vendorId, setup.scope.vendorId));
  const skipped = await harness.request(setup.owner, "POST", "/v1/onboarding/skip/plans");
  expect([skipped.status, skipped.text]).toEqual([200, skipped.text]);
  const own = await harness.db
    .select({ slug: plans.slug, archivedAt: plans.archivedAt })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, setup.scope.vendorId),
        eq(plans.productId, setup.scope.productId),
        eq(plans.slug, "pro"),
        isNull(plans.resellerId),
      ),
    );
  expect(own).toEqual([{ slug: "pro", archivedAt: null }]);
});
