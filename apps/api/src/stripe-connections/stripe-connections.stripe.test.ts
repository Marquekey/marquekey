import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { stripeConnections } from "@marquekey/db/stripe";
import { eq } from "drizzle-orm";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { STRIPE_API_VERSION } from "../infra/stripe.ts";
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
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { connectionSecretAad, STRIPE_WEBHOOK_EVENTS } from "./stripe-connections.service.ts";

describeRealStripe("Stripe connections against Stripe in test mode", () => {
  const harness = useHarness("stripe_connections_real");
  const ledger = newLedger();
  let dashboard: ReturnType<typeof harness.withRoutes>;
  const origin = new URL(REAL_PUBLIC_URL).origin;

  beforeAll(() => {
    harness.deps.stripe = recordingStripe(harness.deps.outbound, ledger);
    dashboard = harness.withRoutes(ROUTE_MODULES, undefined, withRealPublicUrl(harness.deps));
  });

  beforeEach(() => {
    harness.clock.set(new Date());
  });

  afterAll(() => cleanUpStripe(ledger), 120_000);

  function send(owner: TestPrincipal, method: string, path: string, body?: unknown) {
    return dashboard.request(owner, method, path, body, { headers: { origin } });
  }

  test("an api_key connection reads the account and sets up its endpoint and portal; disconnect deletes the endpoint", async () => {
    const owner = harness.principal({ mode: "test" });
    const account = await stripeRest("GET", "/v1/account");
    const created = await send(owner, "POST", "/v1/stripe/connections", { secretKey: realStripeKey });
    expect(created.status).toBe(201);
    const { connection, warnings } = created.json as {
      connection: { id: string; accountId: string; livemode: boolean; status: string; hasWebhookEndpoint: boolean };
      warnings: string[];
    };
    expect(connection).toMatchObject({
      accountId: account.body.id,
      livemode: false,
      status: "active",
      hasWebhookEndpoint: true,
    });
    expect(warnings).toEqual(realStripeKey.startsWith("sk_") ? ["secret_key"] : []);
    const [row] = await harness.db.select().from(stripeConnections).where(eq(stripeConnections.id, connection.id));
    if (!row?.webhookEndpointId || !row.webhookSecretEnc || !row.billingPortalConfigurationId) {
      throw new Error("the connection kept no Stripe side");
    }

    const endpoint = await stripeRest("GET", `/v1/webhook_endpoints/${row.webhookEndpointId}`);
    expect(endpoint.status).toBe(200);
    expect(endpoint.body).toMatchObject({
      url: `${REAL_PUBLIC_URL}/v1/stripe/webhook/${connection.id}`,
      api_version: STRIPE_API_VERSION,
      livemode: false,
      status: "enabled",
      metadata: { connection: connection.id },
    });
    expect([...(endpoint.body.enabled_events as string[])].sort()).toEqual([...STRIPE_WEBHOOK_EVENTS].sort());
    const webhookSecret = await harness.deps.secrets.open(
      harness.db,
      { vendorId: row.vendorId },
      row.webhookSecretEnc,
      connectionSecretAad(row, "webhook"),
    );
    expect(webhookSecret.startsWith("whsec_")).toBe(true);

    const portal = await stripeRest("GET", `/v1/billing_portal/configurations/${row.billingPortalConfigurationId}`);
    expect(portal.status).toBe(200);
    expect(portal.body).toMatchObject({
      active: true,
      livemode: false,
      metadata: { connection: connection.id },
      features: {
        customer_update: { enabled: false },
        invoice_history: { enabled: true },
        payment_method_update: { enabled: true },
        subscription_cancel: { enabled: true, mode: "at_period_end" },
        subscription_update: { enabled: false },
      },
    });

    const checked = await send(owner, "POST", `/v1/stripe/connections/${connection.id}/test`);
    expect(checked.status).toBe(200);
    expect(checked.json).toMatchObject({ isWorking: true, missing: [], connection: { status: "active" } });

    const removed = await send(owner, "DELETE", `/v1/stripe/connections/${connection.id}`);
    expect(removed.status).toBe(200);
    expect(removed.json).toMatchObject({ status: "disconnected", hasWebhookEndpoint: false });
    expect((await stripeRest("GET", `/v1/webhook_endpoints/${row.webhookEndpointId}`)).status).toBe(404);
  });

  test("a key Stripe does not know is stripe_key_invalid and leaves nothing in Stripe", async () => {
    const owner = harness.principal({ mode: "test" });
    const before = ledger.endpoints.size;
    const unknown = `${realStripeKey.slice(0, realStripeKey.indexOf("_test_") + 6)}${"0".repeat(32)}`;
    const response = await send(owner, "POST", "/v1/stripe/connections", { secretKey: unknown });
    expect([response.status, (response.json as { code: string }).code]).toEqual([422, "stripe_key_invalid"]);
    expect(ledger.endpoints.size).toBe(before);
  });
});
