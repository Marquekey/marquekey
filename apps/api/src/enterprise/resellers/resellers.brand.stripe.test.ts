import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { stripeConnections } from "@marquekey/db/stripe";
import { eq } from "drizzle-orm";
import { CLIENT_IP_HEADER } from "../../infra/client-ip.ts";
import { STORE_MODE_HEADER } from "../../infra/host-routing.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { BUYER_TOKEN, resellerShops } from "../../infra/testing/reseller-shops.ts";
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
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { sessionCookieName, storeSessionCookie } from "../../store-accounts/store-accounts.session.ts";

const CLIENT_IP = "198.51.100.7";

describeRealStripe("a reseller sells on its own account against Stripe in test mode", () => {
  const harness = useHarness("resellers_stripe_real");
  const { vendor, partner } = resellerShops(harness);
  const ledger = newLedger();
  let dashboard: ReturnType<typeof harness.withRoutes>;

  beforeAll(() => {
    harness.deps.stripe = recordingStripe(harness.deps.outbound, ledger);
    dashboard = harness.withRoutes(ROUTE_MODULES, undefined, withRealPublicUrl(harness.deps));
  });

  beforeEach(() => {
    harness.clock.set(new Date());
  });

  afterAll(() => cleanUpStripe(ledger), 120_000);

  async function connect(admin: TestPrincipal) {
    const created = await dashboard.request(
      admin,
      "POST",
      "/v1/stripe/connections",
      { secretKey: realStripeKey },
      { headers: { origin: new URL(REAL_PUBLIC_URL).origin } },
    );
    expect([created.status, created.status === 201 ? "" : created.text]).toEqual([201, ""]);
    return (created.json as { connection: { id: string } }).connection.id;
  }

  test("two resellers keep one endpoint each on the same account and the checkout opens on it from their host", async () => {
    const setup = await vendor();
    const globex = await partner(setup, "Globex", connect);
    const initech = await partner(setup, "Initech", connect);
    const account = await stripeRest("GET", "/v1/account");
    const rows = await harness.db
      .select()
      .from(stripeConnections)
      .where(eq(stripeConnections.vendorId, setup.scope.vendorId));
    expect(rows.map((row) => row.resellerId).sort()).toEqual([globex.id, initech.id].sort());
    expect(new Set(rows.map((row) => row.accountId))).toEqual(new Set([String(account.body.id)]));
    for (const row of rows) {
      const endpoint = await stripeRest("GET", `/v1/webhook_endpoints/${row.webhookEndpointId}`);
      expect(String(endpoint.body.url)).toEndWith(`/v1/stripe/webhook/${row.id}`);
    }
    const cookie = storeSessionCookie(
      harness.deps,
      { vendorId: setup.scope.vendorId, mode: "test" },
      `${BUYER_TOKEN}${globex.id}`,
    );
    const answer = await harness.app.request(`http://${globex.host}/v1/store/${globex.slug}/checkout`, {
      method: "POST",
      headers: {
        [CLIENT_IP_HEADER]: CLIENT_IP,
        [STORE_MODE_HEADER]: "test",
        origin: `http://${globex.host}`,
        cookie: `${sessionCookieName("test")}=${cookie}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        storePlanId: globex.storePlanId,
        interval: "P1M",
        instances: 1,
        customerId: globex.customerId,
      }),
    });
    const text = await answer.text();
    expect([answer.status, answer.status === 200 ? "" : text]).toEqual([200, ""]);
    const { orderId } = JSON.parse(text) as { orderId: string };
    const [sessionId] = [...ledger.checkoutSessions];
    const session = await stripeRest("GET", `/v1/checkout/sessions/${sessionId}`, { "expand[]": "line_items" });
    expect(session.body).toMatchObject({ client_reference_id: orderId, status: "open", livemode: false });
    expect(String(session.body.success_url)).toStartWith(`http://${globex.host}/`);
    expect(String(session.body.cancel_url)).toStartWith(`http://${globex.host}/`);
    expect(JSON.stringify(session.body)).not.toMatch(/northwind/i);
  }, 120_000);
});
