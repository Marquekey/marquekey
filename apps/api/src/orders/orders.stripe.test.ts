import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { orders } from "@marquekey/db/orders";
import { productHosts } from "@marquekey/db/product-hosts";
import { storeCustomers } from "@marquekey/db/store-users";
import { stripeConnections, stripeCustomers } from "@marquekey/db/stripe";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { StripeApiError } from "../infra/stripe.ts";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import {
  cleanUpStripe,
  describeRealStripe,
  newLedger,
  REAL_PUBLIC_URL,
  realStripeKey,
  recordingStripe,
  stripeRest,
  withRealPublicUrl,
} from "../infra/testing/stripe.real.ts";
import { useHarness } from "../infra/testing.ts";
import { storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { createStoreSession, storeHostOf } from "../store-accounts/store-accounts.session.ts";
import { connectionAuth } from "../stripe-connections/stripe-connections.service.ts";
import { seedSupportLevels } from "../support-levels/support-levels.service.ts";
import { checkoutParams, type OrderTerms } from "./orders.checkout.ts";

interface Checkout {
  orderId: string;
  url: string;
  expiresAt: string;
}

interface LineItem {
  quantity: number;
  amount_total: number;
  price: { unit_amount: number; recurring: { interval: string; interval_count: number } | null };
}

describeRealStripe("checkout against Stripe in test mode", () => {
  const harness = useHarness("orders_real");
  const random = seededRandom("orders_real");
  const ledger = newLedger();
  let dashboard: ReturnType<typeof harness.withRoutes>;
  let counter = 0;

  beforeAll(() => {
    harness.deps.stripe = recordingStripe(harness.deps.outbound, ledger);
    dashboard = harness.withRoutes(ROUTE_MODULES, undefined, withRealPublicUrl(harness.deps));
  });

  beforeEach(() => {
    harness.clock.set(new Date());
  });

  afterAll(() => cleanUpStripe(ledger), 120_000);

  async function shop() {
    const vendorId = fixtureId(random, "ven_");
    const base = await storeProduct(harness, vendorId, {
      pricingModels: ["plans", "calculator"],
      intervals: [
        { interval: "P1M", discountPercent: 0, enabled: true },
        { interval: "P1Y", discountPercent: 20, enabled: true },
      ],
      storeEnabled: true,
      checkoutEnabled: true,
    });
    const { owner, productId, planId } = base;
    const post = async (path: string, body: unknown) => {
      const response = await harness.request(owner, "POST", path, body);
      expect(response.status).toBe(201);
      return (response.json as { id: string }).id;
    };
    await post("/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 4900, onceAmount: 99_000 });
    const preset = await post("/v1/store-plans", { productId, planId, nameLabels: { en: "Pro" }, isPublished: true });
    await harness.db.transaction((tx) =>
      seedSupportLevels(tx, { vendorId, productId, mode: "test" }, harness.clock.now()),
    );
    const levels = (
      (await harness.request(owner, "GET", `/v1/support-levels?productId=${productId}`)).json as {
        data: { id: string; slug: string }[];
      }
    ).data;
    const standard = levels.find((item) => item.slug === "standard");
    await harness.request(owner, "PATCH", `/v1/support-levels/${standard?.id}`, { monthlyAmount: 5000 });
    const connected = await dashboard.request(
      owner,
      "POST",
      "/v1/stripe/connections",
      { secretKey: realStripeKey },
      { headers: { origin: new URL(REAL_PUBLIC_URL).origin } },
    );
    expect(connected.status).toBe(201);
    const slug = ((await harness.request(owner, "GET", `/v1/products/${productId}`)).json as { slug: string }).slug;
    const host = `shop-${counter++}.orders-real.test`;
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
    const ctx = fixtureContextOf(harness, "orders_real", { vendorId, productId, mode: "test" });
    return { ...base, vendorId, ctx, preset, slug, host };
  }

  async function buyer(s: Awaited<ReturnType<typeof shop>>) {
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
    const customer = await makeCustomer(s.ctx, { name: `Company ${counter++}` });
    await makeContact(s.ctx, { customer, email, portalRole: "manager" });
    const host = await storeHostOf(harness.deps, s.host);
    const session = await harness.db.transaction((tx) =>
      createStoreSession(harness.deps, tx, host, row.id, { ip: "203.0.113.9", userAgent: null }),
    );
    return { email, customerId: customer.id, cookie: `mk_store_test=${session.cookie}` };
  }

  async function checkout(s: Awaited<ReturnType<typeof shop>>, who: { cookie: string }, body: unknown) {
    const response = await harness.request(null, "POST", `http://${s.host}/v1/store/${s.slug}/checkout`, body, {
      headers: { origin: `http://${s.host}`, cookie: who.cookie },
    });
    expect(response.status).toBe(200);
    const opened = response.json as Checkout;
    const [order] = await harness.db.select().from(orders).where(eq(orders.id, opened.orderId));
    if (!order?.stripeCheckoutSessionId) {
      throw new Error(`the order ${opened.orderId} has no session`);
    }
    const session = await stripeRest("GET", `/v1/checkout/sessions/${order.stripeCheckoutSessionId}`, {
      expand: ["line_items"],
    });
    expect(session.status).toBe(200);
    return { opened, order, session: session.body };
  }

  test("a subscription checkout opens a real session with the quote, the customer of the connection and the expiry", async () => {
    const s = await shop();
    const who = await buyer(s);
    const { opened, order, session } = await checkout(s, who, {
      storePlanId: s.preset,
      interval: "P1Y",
      instances: 2,
      supportLevel: "standard",
    });
    const terms = order.terms as unknown as OrderTerms;
    const [stored] = await harness.db
      .select()
      .from(stripeCustomers)
      .where(eq(stripeCustomers.customerId, who.customerId));
    expect(opened.url.startsWith("https://checkout.stripe.com/")).toBe(true);
    const expiresAt = Math.floor(Date.parse(terms.checkout.expiresAt) / 1000);
    expect(opened.expiresAt).toBe(new Date(expiresAt * 1000).toISOString());
    expect(session).toMatchObject({
      id: order.stripeCheckoutSessionId,
      object: "checkout.session",
      livemode: false,
      status: "open",
      mode: "subscription",
      currency: "usd",
      customer: stored?.stripeCustomerId,
      client_reference_id: order.id,
      metadata: { orderId: order.id },
      amount_total: order.amount,
      expires_at: expiresAt,
      success_url: `http://${s.host}/${s.slug}/orders/${order.id}`,
      cancel_url: `http://${s.host}/${s.slug}`,
      url: opened.url,
    });
    const lines = (session.line_items as { data: LineItem[] }).data;
    expect(lines.map((line) => [line.quantity, line.price.unit_amount, line.price.recurring?.interval_count])).toEqual([
      [2, 3920 * 12, 12],
      [1, 4000 * 12, 12],
    ]);
    expect(lines.reduce((sum, line) => sum + line.amount_total, 0)).toBe(order.amount);

    const customer = await stripeRest("GET", `/v1/customers/${stored?.stripeCustomerId}`);
    expect(customer.body).toMatchObject({ email: who.email, metadata: { customerId: who.customerId } });

    const [connection] = await harness.db
      .select()
      .from(stripeConnections)
      .where(eq(stripeConnections.id, order.stripeConnectionId as string));
    if (!connection || !stored) {
      throw new Error("no connection or Stripe customer");
    }
    const client = harness.deps.stripe.client(await connectionAuth(harness.deps, harness.db, connection));
    const { params } = checkoutParams(order, stored.stripeCustomerId);
    const retried = await client.createCheckoutSession(params, order.id);
    expect(retried.id).toBe(order.stripeCheckoutSessionId as string);
    const changed = await client.createCheckoutSession({ ...params, client_reference_id: "other" }, order.id).then(
      () => null,
      (error: unknown) => error,
    );
    expect(changed).toBeInstanceOf(StripeApiError);
    expect([(changed as StripeApiError).status, (changed as StripeApiError).code]).toEqual([400, undefined]);

    const other = await checkout(s, who, { storePlanId: s.preset, interval: "P1M", instances: 1 });
    expect(other.order.id).not.toBe(order.id);
    expect(other.session).toMatchObject({ customer: stored.stripeCustomerId, amount_total: 4900 });
    expect(
      await harness.db.select().from(stripeCustomers).where(eq(stripeCustomers.customerId, who.customerId)),
    ).toHaveLength(1);
    expect(ledger.customers.has(stored.stripeCustomerId)).toBe(true);
  });

  test("a perpetual checkout opens a real one-time payment session for the quoted amount", async () => {
    const s = await shop();
    const who = await buyer(s);
    const { order, session } = await checkout(s, who, { storePlanId: s.preset, interval: "perpetual", instances: 1 });
    expect(order).toMatchObject({ kind: "perpetual", amount: 99_000 });
    expect(session).toMatchObject({
      mode: "payment",
      status: "open",
      amount_total: 99_000,
      currency: "usd",
      client_reference_id: order.id,
      metadata: { orderId: order.id },
    });
    const lines = (session.line_items as { data: LineItem[] }).data;
    expect(lines.map((line) => [line.quantity, line.price.unit_amount, line.price.recurring])).toEqual([
      [1, 99_000, null],
    ]);
  });
});
