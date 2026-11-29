import { platformBillingSettings, vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { cloudPlanPrices, vendorPlans } from "@marquekey/db/cloud-plans";
import { vendors } from "@marquekey/db/vendors";
import { newId } from "@marquekey/platform/ids";
import { and, eq } from "drizzle-orm";
import { assignVendorPlan, planIdOfKey } from "../../cloud-plans/cloud-plans.service.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import type { Harness, TestPrincipal } from "../../infra/testing.ts";
import { seedProfile } from "../../profiles/profiles.service.ts";
import { KEY_AAD, livemodeOf, STRIPE_WEBHOOK_PATH, WEBHOOK_SECRET_AAD } from "../cloud-billing.service.ts";
import { createFakeStripe, type FakeStripe } from "../cloud-billing.stripe.fake.ts";

export const STRIPE_TEST_KEY = "sk_test_cloudbilling0000";
export const WEBHOOK_SECRET = "whsec_cloud_billing_primary";

export async function openBillingLab(
  harness: Harness,
  options: { marquekeyPublicKeys?: string[]; fake?: FakeStripe } = {},
) {
  await seedProfile(harness.deps, "cloud");
  const fake = options.fake ?? createFakeStripe({ secretKey: STRIPE_TEST_KEY, now: () => harness.clock.now() });
  const deps: Deps = {
    ...harness.deps,
    outbound: {
      ...harness.deps.outbound,
      fetch: ((input, init) =>
        new URL(String(input)).host === "api.stripe.com"
          ? fake.fetch(input, init)
          : harness.deps.outbound.fetch(input, init)) as typeof fake.fetch,
    },
    ...(options.marquekeyPublicKeys ? { marquekeyPublicKeys: options.marquekeyPublicKeys } : {}),
  };
  const client = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  let vendorsMade = 0;

  async function insertKey() {
    const portal = await fake.client.createBillingPortalConfiguration({
      features: { invoice_history: { enabled: true } },
    });
    const values = {
      stripeSecretKeyEnc: await harness.deps.secrets.seal(harness.db, "instance", STRIPE_TEST_KEY, KEY_AAD),
      stripeKeyLast4: STRIPE_TEST_KEY.slice(-4),
      livemode: livemodeOf(STRIPE_TEST_KEY),
      stripeAccountId: fake.accountId,
      webhookEndpointId: "we_test",
      webhookSecretEnc: await harness.deps.secrets.seal(harness.db, "instance", WEBHOOK_SECRET, WEBHOOK_SECRET_AAD),
      portalConfigurationId: portal.id,
      currency: "usd",
    };
    await harness.db
      .insert(platformBillingSettings)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: platformBillingSettings.id, set: values });
  }

  async function planId(key: string) {
    const id = await harness.db.transaction((tx) => planIdOfKey(tx, key));
    if (!id) {
      throw new Error(`the plan ${key} is not seeded`);
    }
    return id;
  }

  async function vendorOn(planKey = "dev"): Promise<TestPrincipal> {
    vendorsMade += 1;
    const at = harness.clock.now();
    const vendorId = newId("ven_", at);
    await harness.db.insert(vendors).values({
      id: vendorId,
      name: `Billing ${vendorsMade}`,
      slug: `billing-${vendorsMade}-${vendorId.slice(-6).toLowerCase()}`,
    });
    const id = await planId(planKey);
    await harness.db.transaction((tx) => assignVendorPlan(tx, { vendorId, planId: id, assignedBy: "signup", at }));
    return { vendorId, mode: "test", resellerId: null, role: "owner" };
  }

  async function planOf(vendorId: string) {
    const [row] = await harness.db.select().from(vendorPlans).where(eq(vendorPlans.vendorId, vendorId));
    return row ?? null;
  }

  async function subscriptionOf(vendorId: string) {
    const [row] = await harness.db.select().from(vendorSubscriptions).where(eq(vendorSubscriptions.vendorId, vendorId));
    return row ?? null;
  }

  async function setPrice(planKey: string, interval: "month" | "year", amount: number) {
    const id = await planId(planKey);
    await harness.db
      .insert(cloudPlanPrices)
      .values({ planId: id, interval, currency: "usd", amount })
      .onConflictDoUpdate({
        target: [cloudPlanPrices.planId, cloudPlanPrices.interval, cloudPlanPrices.currency],
        set: { amount },
      });
  }

  async function productOf(planKey: string, interval: "month" | "year" = "month") {
    const id = await planId(planKey);
    const [row] = await harness.db
      .select({ productId: cloudPlanPrices.stripeProductId })
      .from(cloudPlanPrices)
      .where(and(eq(cloudPlanPrices.planId, id), eq(cloudPlanPrices.interval, interval)));
    return row?.productId ?? null;
  }

  async function checkout(principal: TestPrincipal, planKey: string, interval: "month" | "year" = "month") {
    const response = await client.request(principal, "POST", "/v1/cloud/billing/checkout", {
      planId: await planId(planKey),
      interval,
    });
    if (response.status !== 200) {
      throw new Error(`checkout answered ${response.status}: ${response.text}`);
    }
    const url = (response.json as { url: string }).url;
    return url.slice(url.lastIndexOf("/") + 1);
  }

  type FakeObject = ReturnType<typeof fake.objectOf>;

  function deliver(type: string, object: FakeObject, options: { secret?: string; at?: Date } = {}) {
    const signed = fake.signedEvent(type, object, options.secret ?? WEBHOOK_SECRET, options.at);
    return post(signed);
  }

  async function post(signed: { payload: string; header: string }) {
    const response = await client.app.request(STRIPE_WEBHOOK_PATH, {
      method: "POST",
      headers: { "stripe-signature": signed.header, "content-type": "application/json" },
      body: signed.payload,
    });
    return { status: response.status, json: (await response.json().catch(() => null)) as { code?: string } | null };
  }

  async function subscribe(principal: TestPrincipal, planKey: string, interval: "month" | "year" = "month") {
    const sessionId = await checkout(principal, planKey, interval);
    const subscriptionId = fake.payCheckout(sessionId);
    const response = await deliver("checkout.session.completed", fake.objectOf(sessionId));
    if (response.status !== 200) {
      throw new Error(`the webhook answered ${response.status}`);
    }
    return subscriptionId;
  }

  return {
    fake,
    deps,
    client,
    insertKey,
    planId,
    vendorOn,
    planOf,
    subscriptionOf,
    setPrice,
    productOf,
    checkout,
    deliver,
    post,
    subscribe,
  };
}

export type BillingLab = Awaited<ReturnType<typeof openBillingLab>>;
