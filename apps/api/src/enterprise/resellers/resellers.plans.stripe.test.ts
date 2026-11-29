import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { orders } from "@marquekey/db/orders";
import { productHosts } from "@marquekey/db/product-hosts";
import { resellers } from "@marquekey/db/resellers";
import { storeCustomers } from "@marquekey/db/store-users";
import { stripeConnections, stripeCustomers } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { ISSUER_TYP } from "@marquekey/format/schemas";
import { parseCompactJws } from "@marquekey/format/sign";
import { SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { fixtureContextOf } from "../../infra/testing/fixtures.ts";
import {
  cleanUpStripe,
  describeRealStripe,
  newLedger,
  REAL_PUBLIC_URL,
  realStripeKey,
  recordingStripe,
  stripeRest,
  withRealPublicUrl,
} from "../../infra/testing/stripe.real.ts";
import { useHarness } from "../../infra/testing.ts";
import { storeProduct } from "../../prices/testing/store-pricing.fixtures.ts";
import { createStoreSession, storeHostOf } from "../../store-accounts/store-accounts.session.ts";
import { connectionClient } from "../../stripe-connections/stripe-connections.service.ts";
import { subscriptionFacts } from "../../stripe-events/stripe-events.facts.ts";
import { fulfillOrder } from "../../stripe-events/stripe-events.fulfillment.ts";
import { syncSubscription } from "../../stripe-events/stripe-events.sync.ts";
import { renewRequestedCertificates } from "./resellers.plans.ts";

const CLOCK_POLLS = 120;
const POLL_MS = 1000;

describeRealStripe("a reseller plan against Stripe in test mode", () => {
  const harness = useHarness("reseller_plans_real");
  const random = seededRandom("reseller_plans_real");
  const ledger = newLedger();
  const clocks = new Set<string>();
  const stripeProducts = new Set<string>();
  let dashboard: ReturnType<typeof harness.withRoutes>;
  let counter = 0;

  beforeAll(() => {
    harness.deps.stripe = recordingStripe(harness.deps.outbound, ledger);
    dashboard = harness.withRoutes(ROUTE_MODULES, undefined, withRealPublicUrl(harness.deps));
  });

  beforeEach(() => {
    harness.clock.set(new Date());
  });

  afterAll(async () => {
    for (const id of clocks) {
      await stripeRest("DELETE", `/v1/test_helpers/test_clocks/${id}`);
    }
    for (const id of stripeProducts) {
      await stripeRest("POST", `/v1/products/${id}`, { active: false });
    }
    await cleanUpStripe(ledger);
  }, 180_000);

  async function shop() {
    const vendorId = fixtureId(random, "ven_");
    const base = await storeProduct(harness, vendorId, {
      pricingModels: ["plans"],
      intervals: [{ interval: "P1M", discountPercent: 0, enabled: true }],
      storeEnabled: true,
      checkoutEnabled: true,
    });
    const { owner, productId } = base;
    const plan = await harness.request(owner, "POST", "/v1/plans", {
      productId,
      slug: `partner-${counter++}`,
      name: "Partner",
      kind: "reseller",
      features: ["reports"],
      limits: { seats: 50 },
      maxActivations: 5,
      metadata: { reseller: { topology: "tenant" } },
    });
    expect([plan.status, plan.status < 300 ? "" : plan.text]).toEqual([201, ""]);
    const planId = (plan.json as { id: string }).id;
    const post = async (path: string, body: unknown) => {
      const response = await harness.request(owner, "POST", path, body);
      expect(response.status).toBe(201);
      return (response.json as { id: string }).id;
    };
    await post("/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 19_900 });
    const preset = await post("/v1/store-plans", {
      productId,
      planId,
      nameLabels: { en: "Become a reseller" },
      isPublished: true,
    });
    const connected = await dashboard.request(
      owner,
      "POST",
      "/v1/stripe/connections",
      { secretKey: realStripeKey },
      { headers: { origin: new URL(REAL_PUBLIC_URL).origin } },
    );
    expect(connected.status).toBe(201);
    const slug = ((await harness.request(owner, "GET", `/v1/products/${productId}`)).json as { slug: string }).slug;
    const host = `shop-${counter++}.reseller-real.test`;
    await harness.db.insert(productHosts).values({
      id: fixtureId(random, "phost_"),
      vendorId,
      productId,
      mode: "test",
      host,
      source: "txt",
      verificationToken: "token",
      verifiedAt: harness.clock.now(),
    });
    const ctx = fixtureContextOf(harness, "reseller_plans_real", { vendorId, productId, mode: "test" });
    return { ...base, vendorId, ctx, preset, slug, host, resellerPlanId: planId };
  }

  type Shop = Awaited<ReturnType<typeof shop>>;

  async function buyer(s: Shop) {
    const email = `buyer-${counter++}@example.com`;
    const [row] = await harness.db
      .insert(storeCustomers)
      .values({
        id: fixtureId(random, "scu_"),
        vendorId: s.vendorId,
        mode: "test",
        email,
        emailVerifiedAt: harness.clock.now(),
        name: "Ada",
        locale: "en",
        createdAt: harness.clock.now(),
      })
      .returning();
    if (!row) {
      throw new Error("no store customer");
    }
    const customer = await makeCustomer(s.ctx, { name: `Partner Company ${counter++}` });
    await makeContact(s.ctx, { customer, email, portalRole: "manager" });
    const host = await storeHostOf(harness.deps, s.host);
    const session = await harness.db.transaction((tx) =>
      createStoreSession(harness.deps, tx, host, row.id, { ip: "203.0.113.9", userAgent: null }),
    );
    return { email, customerId: customer.id, cookie: `mk_store_test=${session.cookie}` };
  }

  async function ok(answer: Promise<{ status: number; body: Record<string, unknown> }>) {
    const settled = await answer;
    if (settled.status >= 300) {
      throw new Error(`Stripe answered ${settled.status}: ${JSON.stringify(settled.body).slice(0, 300)}`);
    }
    return settled.body;
  }

  async function connectionOf(s: Shop) {
    const [row] = await harness.db.select().from(stripeConnections).where(eq(stripeConnections.vendorId, s.vendorId));
    if (!row) {
      throw new Error("no connection");
    }
    return row;
  }

  async function clockedCustomer(s: Shop, customerId: string, email: string) {
    const frozen = Math.floor(harness.clock.now().getTime() / 1000);
    const clock = await ok(stripeRest("POST", "/v1/test_helpers/test_clocks", { frozen_time: frozen }));
    clocks.add(clock.id as string);
    const customer = await ok(
      stripeRest("POST", "/v1/customers", {
        email,
        test_clock: clock.id as string,
        payment_method: "pm_card_visa",
        invoice_settings: { default_payment_method: "pm_card_visa" },
      }),
    );
    const connection = await connectionOf(s);
    await harness.db.insert(stripeCustomers).values({
      vendorId: s.vendorId,
      mode: "test",
      stripeConnectionId: connection.id,
      customerId,
      stripeCustomerId: customer.id as string,
      createdAt: harness.clock.now(),
    });
    return { clockId: clock.id as string, frozen, stripeCustomerId: customer.id as string };
  }

  async function advance(clockId: string, to: number) {
    await ok(stripeRest("POST", `/v1/test_helpers/test_clocks/${clockId}/advance`, { frozen_time: to }));
    for (let poll = 0; poll < CLOCK_POLLS; poll += 1) {
      const state = await ok(stripeRest("GET", `/v1/test_helpers/test_clocks/${clockId}`));
      if (state.status === "ready") {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    throw new Error("the test clock did not finish");
  }

  async function checkoutOf(s: Shop, who: { cookie: string }) {
    const response = await harness.request(
      null,
      "POST",
      `http://${s.host}/v1/store/${s.slug}/checkout`,
      { storePlanId: s.preset, interval: "P1M", instances: 1 },
      { headers: { origin: `http://${s.host}`, cookie: who.cookie } },
    );
    expect([response.status, response.status < 300 ? "" : response.text]).toEqual([200, ""]);
    const [order] = await harness.db
      .select()
      .from(orders)
      .where(eq(orders.id, (response.json as { orderId: string }).orderId));
    if (!order?.stripeCheckoutSessionId) {
      throw new Error("the order has no session");
    }
    return order;
  }

  test("the checkout of a reseller plan opens a real session for one unit at the quoted price", async () => {
    const s = await shop();
    const who = await buyer(s);
    const order = await checkoutOf(s, who);
    expect(order.kind).toBe("reseller");
    const session = await ok(
      stripeRest("GET", `/v1/checkout/sessions/${order.stripeCheckoutSessionId}`, { expand: ["line_items"] }),
    );
    expect(session).toMatchObject({ mode: "subscription", status: "open", amount_total: 19_900 });
    const lines = (session.line_items as { data: { quantity: number }[] }).data;
    expect(lines.map((line) => line.quantity)).toEqual([1]);
  }, 120_000);

  test("a real subscription renews the certificate on its paid invoice and ending it ends the reseller", async () => {
    const s = await shop();
    const who = await buyer(s);
    const { clockId, frozen, stripeCustomerId } = await clockedCustomer(s, who.customerId, who.email);
    const order = await checkoutOf(s, who);
    const product = await ok(stripeRest("POST", "/v1/products", { name: "Marquekey reseller test" }));
    stripeProducts.add(product.id as string);
    const created = await ok(
      stripeRest("POST", "/v1/subscriptions", {
        customer: stripeCustomerId,
        metadata: { orderId: order.id },
        items: [
          {
            quantity: 1,
            price_data: {
              currency: order.currency,
              unit_amount: order.amount,
              product: product.id as string,
              recurring: { interval: "month", interval_count: 1 },
            },
          },
        ],
      }),
    );
    const connection = await connectionOf(s);
    const client = await connectionClient(harness.deps, connection);
    const subscription = await client.retrieveSubscription(created.id as string);
    const facts = subscriptionFacts(subscription);
    await harness.db.transaction((tx) =>
      fulfillOrder(
        harness.deps,
        tx,
        order,
        {
          sessionId: order.stripeCheckoutSessionId as string,
          mode: "subscription",
          isPaid: true,
          amount: order.amount,
          currency: order.currency,
          customer: stripeCustomerId,
          paymentIntentId: null,
          paidThroughAt: facts.periodEnd,
          subscription: facts,
          charge: null,
        },
        { actor: { type: "system" }, onIssueError: "throw" },
      ),
    );
    const [paid] = await harness.db.select().from(orders).where(eq(orders.id, order.id));
    expect(paid?.status).toBe("paid");
    const resellerId = paid?.soldResellerId as string;
    const issuer = async () => {
      const [row] = await harness.db
        .select()
        .from(resellerIssuers)
        .where(and(eq(resellerIssuers.resellerId, resellerId), eq(resellerIssuers.status, "active")));
      return row;
    };
    const claimsOf = (token: string | null | undefined) =>
      parseCompactJws(token ?? "", ISSUER_TYP).payload as unknown as { exp: number; limits: Record<string, number> };
    const reseller = async () => {
      const [row] = await harness.db.select().from(resellers).where(eq(resellers.id, resellerId));
      return row;
    };
    expect(await reseller()).toMatchObject({ status: "active", topology: "tenant" });
    const before = claimsOf((await issuer())?.certificate);
    expect(before.limits).toEqual({ seats: 50 });
    const [local] = await harness.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.stripeSubscriptionId, created.id as string));
    expect(local).toMatchObject({ kind: "reseller", resellerId });
    await syncSubscription(harness.deps, local?.id as string);
    expect((await reseller())?.renewalRequestedAt).toBeNull();
    await advance(clockId, frozen + 33 * SECONDS.day);
    harness.clock.advance(33 * SECONDS.day * 1000);
    await syncSubscription(harness.deps, local?.id as string);
    expect((await reseller())?.renewalRequestedAt).not.toBeNull();
    await renewRequestedCertificates(harness.deps);
    const after = claimsOf((await issuer())?.certificate);
    expect(after.exp).toBeGreaterThan(before.exp);
    const lower = await harness.request(s.owner, "POST", "/v1/plans", {
      productId: s.productId,
      slug: `partner-low-${counter++}`,
      name: "Partner low",
      kind: "reseller",
      features: ["reports"],
      limits: { seats: 10 },
      metadata: { reseller: { topology: "tenant" } },
    });
    const changed = await harness.request(s.owner, "POST", `/v1/resellers/${resellerId}/plan`, {
      planId: (lower.json as { id: string }).id,
      unitAmount: 9900,
    });
    expect([changed.status, changed.status < 300 ? "" : changed.text]).toEqual([200, ""]);
    const repriced = await client.retrieveSubscription(created.id as string);
    expect(repriced.items.data[0]?.price.unit_amount).toBe(9900);
    await ok(stripeRest("DELETE", `/v1/subscriptions/${created.id as string}`));
    await syncSubscription(harness.deps, local?.id as string);
    expect(await reseller()).toMatchObject({ status: "ended" });
    expect((await issuer())?.status).toBe("active");
  }, 300_000);
});
