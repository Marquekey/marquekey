import { afterAll, beforeAll, expect, test } from "bun:test";
import { platformBillingSettings } from "@marquekey/db/cloud-billing";
import { cloudPlanPrices, cloudPlans, vendorPlanChanges, vendorPlans } from "@marquekey/db/cloud-plans";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { vendors } from "@marquekey/db/vendors";
import { newId } from "@marquekey/platform/ids";
import { and, eq } from "drizzle-orm";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import { planChangeUrl } from "../cloud-plans/cloud-plans.service.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../license/license.test-lab.ts";
import { createCloudVendor } from "../vendors/vendors.service.ts";
import { type BillingLab, openBillingLab, STRIPE_TEST_KEY } from "./test/cloud-billing.lab.ts";

const harness = useHarness("cloud_billing");
let lab: BillingLab;

beforeAll(async () => {
  lab = await openBillingLab(harness);
});

interface Billing {
  hasBilling: boolean;
  hasCustomer: boolean;
  plan: { planKey: string; isManagedByOperator: boolean } | null;
  limits: { activeLicenses: number } | null;
  usage: { activeLicenses: number; products: number };
  overLimitSince: string | null;
  overLimitGraceEndsAt: string | null;
  noticePercent: number | null;
  status: string;
  readOnlyAt: string | null;
  subscription: {
    status: string;
    cancelAtPeriodEnd: boolean;
    pastDueSince: string | null;
    price: { amount: number; interval: string } | null;
  } | null;
  plans: { planKey: string; prices: { interval: string; amount: number }[] }[];
}

const codeOf = (response: { json: unknown }) => (response.json as { code?: string } | null)?.code;

async function billingOf(principal: TestPrincipal): Promise<Billing> {
  const response = await lab.client.request(principal, "GET", "/v1/cloud/billing");
  expect(response.status).toBe(200);
  return response.json as Billing;
}

async function changeTo(principal: TestPrincipal, planKey: string) {
  return lab.client.request(principal, "PUT", "/v1/cloud/billing/subscription", {
    planId: await lab.planId(planKey),
    interval: "month",
  });
}

function priceOf(view: Billing, planKey: string, interval: string) {
  const price = view.plans
    .find((plan) => plan.planKey === planKey)
    ?.prices.find((entry) => entry.interval === interval);
  if (!price) {
    throw new Error(`${planKey} has no ${interval} price`);
  }
  return price.amount;
}

function lastUpdateOf(subscriptionId: string) {
  const update = lab.fake.requests.findLast(
    (request) => request.method === "POST" && request.path === `/v1/subscriptions/${subscriptionId}`,
  );
  return new URLSearchParams(update?.body ?? "");
}

async function eventsOf(vendorId: string, action: string) {
  return harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, action)));
}

test("without a saved key the vendor sees no billing and a checkout answers 409 billing_not_configured", async () => {
  const owner = await lab.vendorOn();
  const view = await billingOf(owner);
  expect(view).toMatchObject({ hasBilling: false, hasCustomer: false, plan: { planKey: "dev" }, subscription: null });
  expect(view.plans.map((plan) => plan.planKey)).toEqual(["dev", "starter", "growth", "scale"]);
  const response = await lab.client.request(owner, "POST", "/v1/cloud/billing/checkout", {
    planId: await lab.planId("starter"),
  });
  expect([response.status, codeOf(response)]).toEqual([409, "billing_not_configured"]);
  expect((await lab.planOf(owner.vendorId))?.planId).toBe(await lab.planId("dev"));
  await lab.insertKey();
});

test("only the owner reaches Billing", async () => {
  const owner = await lab.vendorOn();
  for (const role of ["admin", "developer", "sales", "support", "viewer"] as const) {
    const member = { ...owner, role };
    expect((await lab.client.request(member, "GET", "/v1/cloud/billing")).status).toBe(403);
    const checkout = await lab.client.request(member, "POST", "/v1/cloud/billing/checkout", {
      planId: await lab.planId("starter"),
    });
    expect(checkout.status).toBe(403);
  }
});

test("a checkout creates the customer and one session, and the webhook puts the vendor on the plan", async () => {
  const owner = await lab.vendorOn();
  const sessionId = await lab.checkout(owner, "starter");
  const created = lab.fake.objectOf(sessionId) as { customer: string; client_reference_id: string };
  expect(created.client_reference_id).toBe(owner.vendorId);
  expect((await lab.subscriptionOf(owner.vendorId))?.stripeCustomerId).toBe(created.customer);
  expect(await lab.productOf("starter")).toStartWith("prod_");
  const subscriptionId = lab.fake.payCheckout(sessionId);
  expect((await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId))).status).toBe(200);
  const view = await billingOf(owner);
  expect(view).toMatchObject({
    hasCustomer: true,
    plan: { planKey: "starter" },
    limits: { activeLicenses: 500 },
    subscription: { status: "active", cancelAtPeriodEnd: false },
  });
  expect((await lab.subscriptionOf(owner.vendorId))?.stripeSubscriptionId).toBe(subscriptionId);
  expect((await lab.planOf(owner.vendorId))?.assignedBy).toBe("stripe");
  const [change] = await harness.db
    .select()
    .from(vendorPlanChanges)
    .where(eq(vendorPlanChanges.vendorId, owner.vendorId));
  expect(change).toMatchObject({ reason: "checkout", toPlanId: await lab.planId("starter"), actor: "system" });
  expect(await eventsOf(owner.vendorId, "vendor.plan_changed")).toHaveLength(1);
  expect(await eventsOf(owner.vendorId, "billing.checkout_started")).toHaveLength(1);
});

test("a new checkout expires the open session of the vendor, so only one stays open", async () => {
  const owner = await lab.vendorOn();
  const first = await lab.checkout(owner, "starter");
  const second = await lab.checkout(owner, "growth");
  expect((lab.fake.objectOf(first) as { status: string }).status).toBe("expired");
  expect((lab.fake.objectOf(second) as { status: string }).status).toBe("open");
  expect(() => lab.fake.payCheckout(first)).toThrow();
});

test("a live subscription refuses a second checkout; Dev, Enterprise and a missing period are not on sale", async () => {
  const owner = await lab.vendorOn();
  await lab.subscribe(owner, "starter");
  const again = await lab.client.request(owner, "POST", "/v1/cloud/billing/checkout", {
    planId: await lab.planId("growth"),
  });
  expect([again.status, codeOf(again)]).toEqual([409, "subscription_exists"]);
  const fresh = await lab.vendorOn();
  await harness.db
    .delete(cloudPlanPrices)
    .where(and(eq(cloudPlanPrices.planId, await lab.planId("starter")), eq(cloudPlanPrices.interval, "year")));
  for (const [planKey, interval] of [
    ["dev", "month"],
    ["enterprise", "month"],
    ["starter", "year"],
  ] as const) {
    const response = await lab.client.request(fresh, "POST", "/v1/cloud/billing/checkout", {
      planId: await lab.planId(planKey),
      interval,
    });
    expect([planKey, interval, response.status, codeOf(response)]).toEqual([planKey, interval, 404, "not_found"]);
  }
});

test("a yearly price sells a yearly subscription with a single item", async () => {
  await lab.setPrice("growth", "year", 99_000);
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "growth", "year");
  const subscription = lab.fake.objectOf(subscriptionId) as {
    items: { data: { price: { unit_amount: number; recurring: { interval: string } } }[] };
  };
  expect(subscription.items.data).toHaveLength(1);
  expect(subscription.items.data[0]?.price).toMatchObject({ unit_amount: 99_000, recurring: { interval: "year" } });
  expect((await billingOf(owner)).plan?.planKey).toBe("growth");
});

test("a vendor on a plan of the operator gets 409 plan_managed_by_operator", async () => {
  const owner = await lab.vendorOn("enterprise");
  const response = await lab.client.request(owner, "POST", "/v1/cloud/billing/checkout", {
    planId: await lab.planId("starter"),
  });
  expect([response.status, codeOf(response)]).toEqual([409, "plan_managed_by_operator"]);
  expect((await billingOf(owner)).plan).toMatchObject({ planKey: "enterprise", isManagedByOperator: true });
});

test("changing the plan: a larger one is charged at once, a smaller one gives credit, a declined card changes nothing", async () => {
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "starter");
  const up = await changeTo(owner, "growth");
  expect(up.status).toBe(200);
  expect((up.json as Billing).plan?.planKey).toBe("growth");
  const upgraded = lab.fake.objectOf(subscriptionId) as { latest_invoice: string };
  expect((lab.fake.objectOf(upgraded.latest_invoice) as { status: string }).status).toBe("paid");
  const down = await changeTo(owner, "starter");
  expect((down.json as Billing).plan?.planKey).toBe("starter");
  expect(lab.fake.prorations(subscriptionId).some((amount) => amount < 0)).toBe(true);
  lab.fake.setCard("declined");
  const declined = await changeTo(owner, "scale");
  lab.fake.setCard("ok");
  expect([declined.status, codeOf(declined)]).toEqual([402, "payment_failed"]);
  expect((await billingOf(owner)).plan?.planKey).toBe("starter");
  const reasons = (
    await harness.db.select().from(vendorPlanChanges).where(eq(vendorPlanChanges.vendorId, owner.vendorId))
  ).map((row) => row.reason);
  expect(reasons.sort()).toEqual(["checkout", "downgrade", "upgrade"]);
});

test("Billing shows the price the subscription pays, and a smaller plan in the same interval is credit", async () => {
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "growth");
  const view = await billingOf(owner);
  expect(view.subscription?.price).toEqual({ amount: priceOf(view, "growth", "month"), interval: "month" });
  const down = await changeTo(owner, "starter");
  expect((down.json as Billing).subscription?.price).toEqual({
    amount: priceOf(view, "starter", "month"),
    interval: "month",
  });
  const sent = lastUpdateOf(subscriptionId);
  expect([sent.get("proration_behavior"), sent.get("payment_behavior")]).toEqual(["create_prorations", null]);
});

test("another interval is invoiced at once even towards a smaller total, and a declined card changes nothing", async () => {
  await lab.setPrice("starter", "year", 29_000);
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "starter", "year");
  const view = await billingOf(owner);
  expect(priceOf(view, "growth", "month")).toBeLessThan(priceOf(view, "starter", "year"));
  expect(view.subscription?.price).toEqual({ amount: priceOf(view, "starter", "year"), interval: "year" });
  const moved = await lab.client.request(owner, "PUT", "/v1/cloud/billing/subscription", {
    planId: await lab.planId("growth"),
    interval: "month",
  });
  expect(moved.status).toBe(200);
  expect((moved.json as Billing).subscription?.price).toEqual({
    amount: priceOf(view, "growth", "month"),
    interval: "month",
  });
  const sent = lastUpdateOf(subscriptionId);
  expect([sent.get("proration_behavior"), sent.get("payment_behavior")]).toEqual([
    "always_invoice",
    "error_if_incomplete",
  ]);
  lab.fake.setCard("declined");
  const declined = await lab.client.request(owner, "PUT", "/v1/cloud/billing/subscription", {
    planId: await lab.planId("starter"),
    interval: "year",
  });
  lab.fake.setCard("ok");
  expect([declined.status, codeOf(declined)]).toEqual([402, "payment_failed"]);
  expect((await billingOf(owner)).plan?.planKey).toBe("growth");
});

test("moving to a larger plan clears the exceeded licenses at once", async () => {
  const owner = await lab.vendorOn();
  await harness.db
    .update(vendorPlans)
    .set({ overLimitSince: new Date("2025-11-01T00:00:00Z") })
    .where(eq(vendorPlans.vendorId, owner.vendorId));
  const exceeded = await billingOf(owner);
  expect(exceeded.overLimitSince).not.toBeNull();
  expect(exceeded.overLimitGraceEndsAt).not.toBeNull();
  expect(exceeded.noticePercent).not.toBeNull();
  expect(exceeded.status).toBe("active");
  await lab.subscribe(owner, "growth");
  expect((await billingOf(owner)).overLimitSince).toBeNull();
});

test("a restricted vendor has no grace left: the grace ends when the licenses went over", async () => {
  const owner = await lab.vendorOn();
  const overSince = new Date(harness.clock.now().getTime() - 86_400_000);
  await harness.db
    .update(vendorPlans)
    .set({ overLimitSince: overSince })
    .where(eq(vendorPlans.vendorId, owner.vendorId));
  await harness.db.update(vendors).set({ status: "restricted" }).where(eq(vendors.id, owner.vendorId));
  const view = await billingOf(owner);
  expect(view.status).toBe("restricted");
  expect(view.overLimitGraceEndsAt).toBe(overSince.toISOString());
});

test("going back to Dev waits for the end of the period, keeping the plan undoes it, and the deletion applies Dev", async () => {
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "starter");
  const cancel = await lab.client.request(owner, "POST", "/v1/cloud/billing/cancel");
  expect(cancel.status).toBe(200);
  expect(cancel.json as Billing).toMatchObject({
    plan: { planKey: "starter" },
    subscription: { cancelAtPeriodEnd: true },
  });
  const resume = await lab.client.request(owner, "POST", "/v1/cloud/billing/resume");
  expect((resume.json as Billing).subscription?.cancelAtPeriodEnd).toBe(false);
  await lab.client.request(owner, "POST", "/v1/cloud/billing/cancel");
  lab.fake.setStatus(subscriptionId, "canceled");
  expect((await lab.deliver("customer.subscription.deleted", lab.fake.objectOf(subscriptionId))).status).toBe(200);
  const view = await billingOf(owner);
  expect(view).toMatchObject({ plan: { planKey: "dev" }, subscription: null });
  expect((await lab.planOf(owner.vendorId))?.assignedBy).toBe("stripe");
});

test("an owner who already owns a Dev vendor can't send another one back to Dev", async () => {
  const paid = await lab.vendorOn();
  await lab.subscribe(paid, "starter");
  const prepared = await harness.preparePrincipal(paid);
  const other = await lab.vendorOn();
  await harness.db.insert(memberships).values({
    id: newId("mem_", harness.clock.now()),
    vendorId: other.vendorId,
    userId: prepared.userId,
    role: "owner",
  });
  const response = await lab.client.request({ ...paid, userId: prepared.userId }, "POST", "/v1/cloud/billing/cancel");
  expect([response.status, codeOf(response)]).toEqual([409, "free_vendor_limit"]);
});

test("with a downgrade to Dev scheduled the owner can't create another Dev vendor, and asking again still works", async () => {
  const paid = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(paid, "starter");
  const { userId } = await harness.preparePrincipal(paid);
  const owner = { ...paid, userId };
  expect((await lab.client.request(owner, "POST", "/v1/cloud/billing/cancel")).status).toBe(200);
  expect((await lab.client.request(owner, "POST", "/v1/cloud/billing/cancel")).status).toBe(200);
  const created = harness.db.transaction((tx) => createCloudVendor(lab.deps, tx, { userId, vendorName: "Second Dev" }));
  await expect(created).rejects.toMatchObject({ code: "free_vendor_limit" });
  lab.fake.setStatus(subscriptionId, "canceled");
  expect((await lab.deliver("customer.subscription.deleted", lab.fake.objectOf(subscriptionId))).status).toBe(200);
  const devOwned = await harness.db
    .select({ id: memberships.vendorId })
    .from(memberships)
    .innerJoin(vendorPlans, eq(vendorPlans.vendorId, memberships.vendorId))
    .innerJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .where(and(eq(memberships.userId, userId), eq(memberships.role, "owner"), eq(cloudPlans.key, "dev")));
  expect(devOwned).toHaveLength(1);
});

test("while Stripe schedules the downgrade the owner can't create a Dev vendor", async () => {
  const paid = await lab.vendorOn();
  await lab.subscribe(paid, "starter");
  const { userId } = await harness.preparePrincipal(paid);
  const owner = { ...paid, userId };
  const outbound = lab.deps.outbound;
  const stripeFetch = outbound.fetch;
  let created: unknown = null;
  outbound.fetch = async (input, init) => {
    if (created === null && init?.method === "POST" && String(input).includes("/v1/subscriptions/")) {
      created = await harness.db
        .transaction((tx) => createCloudVendor(lab.deps, tx, { userId, vendorName: "Racing Dev" }))
        .then(() => "created")
        .catch((error: { code?: string }) => error.code);
    }
    return stripeFetch(input, init);
  };
  try {
    expect((await lab.client.request(owner, "POST", "/v1/cloud/billing/cancel")).status).toBe(200);
  } finally {
    outbound.fetch = stripeFetch;
  }
  expect(created).toBe("free_vendor_limit");
});

test("an unpaid subscription still exists in Stripe: a checkout answers subscription_exists", async () => {
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "starter");
  lab.fake.setStatus(subscriptionId, "unpaid");
  expect((await lab.deliver("customer.subscription.updated", lab.fake.objectOf(subscriptionId))).status).toBe(200);
  expect((await billingOf(owner)).subscription?.status).toBe("unpaid");
  const response = await lab.client.request(owner, "POST", "/v1/cloud/billing/checkout", {
    planId: await lab.planId("starter"),
    interval: "month",
  });
  expect([response.status, codeOf(response)]).toEqual([409, "subscription_exists"]);
});

test("opening the Stripe portal needs a recent sign-in", async () => {
  const owner = await lab.vendorOn();
  await lab.subscribe(owner, "starter");
  const stale = { ...owner, authenticatedAt: new Date(harness.clock.now().getTime() - 3_600_000) };
  const refused = await lab.client.request(stale, "POST", "/v1/cloud/billing/portal");
  expect([refused.status, codeOf(refused)]).toEqual([403, "reauth_required"]);
  expect((await lab.client.request(owner, "POST", "/v1/cloud/billing/portal")).status).toBe(200);
});

test("with the payment failed the vendor can pay in the portal, cancel and see Billing, but not change plan", async () => {
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "starter");
  lab.fake.setCard("declined");
  lab.fake.renew(subscriptionId);
  lab.fake.setCard("ok");
  const invoice = (lab.fake.objectOf(subscriptionId) as { latest_invoice: string }).latest_invoice;
  expect((await lab.deliver("invoice.payment_failed", lab.fake.objectOf(invoice))).status).toBe(200);
  const view = await billingOf(owner);
  expect(view.subscription).toMatchObject({ status: "past_due" });
  expect(view.subscription?.pastDueSince).not.toBeNull();
  expect(view.readOnlyAt).not.toBeNull();
  expect(view.plan?.planKey).toBe("starter");
  const change = await changeTo(owner, "growth");
  expect([change.status, codeOf(change)]).toEqual([402, "payment_required"]);
  const portal = await lab.client.request(owner, "POST", "/v1/cloud/billing/portal");
  expect((portal.json as { url: string }).url).toStartWith("https://billing.stripe.test/");
  expect((await lab.client.request(owner, "POST", "/v1/cloud/billing/cancel")).status).toBe(200);
});

test("the portal needs a customer", async () => {
  const owner = await lab.vendorOn();
  const response = await lab.client.request(owner, "POST", "/v1/cloud/billing/portal");
  expect([response.status, codeOf(response)]).toEqual([409, "billing_no_customer"]);
});

test("sync applies the live subscription before the webhook arrives", async () => {
  const owner = await lab.vendorOn();
  const sessionId = await lab.checkout(owner, "scale");
  lab.fake.payCheckout(sessionId);
  expect((await billingOf(owner)).plan?.planKey).toBe("dev");
  const synced = await lab.client.request(owner, "POST", "/v1/cloud/billing/sync");
  expect((synced.json as Billing).plan?.planKey).toBe("scale");
});

test("a vendor capability locked by the plan sends to the plan change page", async () => {
  const owner = await lab.vendorOn();
  const failure = await assertCapabilityEnabled(lab.deps, "auth.sso", owner.vendorId).catch((error: unknown) => error);
  expect(failure).toMatchObject({
    code: "feature_not_licensed",
    extra: { upgradeUrl: planChangeUrl(harness.config.MARQUEKEY_PUBLIC_URL) },
  });
  expect(planChangeUrl(harness.config.MARQUEKEY_PUBLIC_URL)).toEndWith("/dashboard/billing");
});

const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R0",
  mode: "test",
  resellerId: null,
  isOperator: true,
};

test("the operator saves the key: the endpoint and the portal are created and no secret comes back", async () => {
  const response = await lab.client.request(OPERATOR, "PUT", "/v1/cloud/operator/billing", {
    stripeSecretKey: STRIPE_TEST_KEY,
    currency: "usd",
  });
  expect(response.status).toBe(200);
  expect(response.text).not.toContain(STRIPE_TEST_KEY);
  expect(response.text).not.toContain("whsec_");
  expect(response.json).toMatchObject({
    hasStripeKey: true,
    keyLast4: STRIPE_TEST_KEY.slice(-4),
    livemode: false,
    stripeAccountId: lab.fake.accountId,
    webhook: { hasEndpoint: true, endpointUrl: expect.stringContaining("/v1/cloud/stripe/webhook") },
    hasPortalConfiguration: true,
  });
  const [stored] = await harness.db.select().from(platformBillingSettings);
  expect(stored?.stripeSecretKeyEnc).not.toContain(STRIPE_TEST_KEY);
  const endpoint = lab.fake.requests.find(
    (request) => request.method === "POST" && request.path === "/v1/webhook_endpoints",
  );
  expect(decodeURIComponent(endpoint?.body ?? "")).toContain("enabled_events[]=invoice.paid");
  const bad = await lab.client.request(OPERATOR, "PUT", "/v1/cloud/operator/billing", { stripeSecretKey: "nope" });
  expect([bad.status, codeOf(bad)]).toEqual([422, "billing_key_invalid"]);
  await lab.insertKey();
});

test("a live subscription blocks removing the key", async () => {
  const owner = await lab.vendorOn();
  await lab.subscribe(owner, "starter");
  const response = await lab.client.request(OPERATOR, "DELETE", "/v1/cloud/operator/billing/stripe-key");
  expect([response.status, codeOf(response)]).toEqual([409, "billing_has_subscriptions"]);
});

test("the operator sets a price; vendors who pay keep the price they bought", async () => {
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "starter");
  const response = await lab.client.request(
    OPERATOR,
    "PUT",
    `/v1/cloud/operator/plans/${await lab.planId("starter")}/price`,
    { interval: "month", amount: 3_900 },
  );
  expect(response.json).toMatchObject({ interval: "month", currency: "usd", amount: 3_900, isActive: true });
  const prices = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/billing/prices");
  const listed = (prices.json as { data: { planName: string; prices: { interval: string; amount: number }[] }[] }).data;
  const starter = listed.find((plan) => plan.planName === "Starter")?.prices ?? [];
  expect(starter.filter((price) => price.interval === "month").map((price) => price.amount)).toEqual([3_900]);
  const subscription = lab.fake.objectOf(subscriptionId) as { items: { data: { price: { unit_amount: number } }[] } };
  expect(subscription.items.data[0]?.price.unit_amount).toBe(2_900);
  await lab.setPrice("starter", "month", 2_900);
});

let issuer: MarquekeyIssuer | null = null;

afterAll(async () => {
  await issuer?.close();
});

test("without the operator license the vendors still buy, change, cancel and open the portal; the operator panel is locked", async () => {
  issuer = await startMarquekeyIssuer(() => harness.clock.now());
  const unlicensed = await openBillingLab(harness, { marquekeyPublicKeys: [issuer.publicKey], fake: lab.fake });
  const owner = await lab.vendorOn();
  const sessionId = await unlicensed.checkout(owner, "starter");
  const subscriptionId = lab.fake.payCheckout(sessionId);
  expect((await unlicensed.deliver("checkout.session.completed", lab.fake.objectOf(sessionId))).status).toBe(200);
  expect(lab.fake.objectOf(subscriptionId)).toBeDefined();
  const change = await unlicensed.client.request(owner, "PUT", "/v1/cloud/billing/subscription", {
    planId: await lab.planId("growth"),
  });
  expect(change.status).toBe(200);
  expect((await unlicensed.client.request(owner, "POST", "/v1/cloud/billing/portal")).status).toBe(200);
  expect((await unlicensed.client.request(owner, "POST", "/v1/cloud/billing/cancel")).status).toBe(200);
  for (const [method, path] of [
    ["GET", "/v1/cloud/operator/billing"],
    ["GET", "/v1/cloud/operator/billing/prices"],
    ["DELETE", "/v1/cloud/operator/billing/stripe-key"],
  ] as const) {
    const response = await unlicensed.client.request(OPERATOR, method, path);
    expect([path, response.status, codeOf(response)]).toEqual([path, 403, "feature_not_licensed"]);
  }
  const [plan] = await harness.db.select().from(cloudPlans).where(eq(cloudPlans.key, "growth"));
  expect((await lab.planOf(owner.vendorId))?.planId).toBe(plan?.id ?? "");
});
