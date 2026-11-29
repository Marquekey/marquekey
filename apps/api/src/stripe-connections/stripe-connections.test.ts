import { beforeEach, expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { instanceSecrets } from "@marquekey/db/instance";
import { notificationEvents } from "@marquekey/db/notifications";
import { productModes } from "@marquekey/db/products";
import { stripeConnections } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { STRIPE_API_VERSION } from "../infra/stripe.ts";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import { FakeStripe, fakeAccountIdOf } from "../infra/testing/stripe.fake.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { setConnectPlatform } from "./stripe-connections.connect.ts";
import { connectionSecretAad, revokeStripeConnection, STRIPE_WEBHOOK_EVENTS } from "./stripe-connections.service.ts";

const harness = useHarness("stripe_connections");
let stripe: FakeStripe;
let keys = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

function newKey(mode: "test" | "live", kind: "rk" | "sk" = "rk"): string {
  keys += 1;
  return `${kind}_${mode}_Key${String(keys).padStart(4, "0")}${"x".repeat(24)}`;
}

interface Connection {
  id: string;
  kind: string;
  accountId: string;
  status: string;
  lastError: string | null;
  productIds: string[];
  hasWebhookEndpoint: boolean;
}

async function vendor(mode: "test" | "live" = "test") {
  const owner = harness.principal({ mode });
  const ctx = fixtureContextOf(harness, "stripe", { vendorId: owner.vendorId, mode });
  await seedProduct(ctx);
  return { owner, ctx, productId: ctx.tenant.productId };
}

async function connect(owner: TestPrincipal, secretKey: string) {
  const response = await harness.request(owner, "POST", "/v1/stripe/connections", { secretKey });
  return { ...response, created: response.json as { connection: Connection; warnings: string[] } };
}

async function rowOf(id: string) {
  const [row] = await harness.db.select().from(stripeConnections).where(eq(stripeConnections.id, id));
  if (!row) {
    throw new Error(`no connection ${id}`);
  }
  return row;
}

async function actionsOf(vendorId: string) {
  const rows = await harness.db.select().from(events).where(eq(events.vendorId, vendorId));
  return rows.map((row) => row.action);
}

async function assignmentOf(vendorId: string, productId: string, mode: string) {
  const [row] = await harness.db
    .select({ id: productModes.stripeConnectionId })
    .from(productModes)
    .where(
      and(eq(productModes.vendorId, vendorId), eq(productModes.productId, productId), eq(productModes.mode, mode)),
    );
  return row?.id ?? null;
}

async function liveSubscription(ctx: Awaited<ReturnType<typeof vendor>>["ctx"], connectionId: string, days: number) {
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  return makeSubscription(ctx, {
    license,
    connection: { id: connectionId } as never,
    currentPeriodStart: harness.clock.now(),
    currentPeriodEnd: addDays(harness.clock.now(), days),
  });
}

test("a restricted key connects: endpoint, portal configuration, sealed secrets, first products and the event", async () => {
  const { owner, productId } = await vendor();
  const secretKey = newKey("test");
  const { status, created, text } = await connect(owner, secretKey);
  expect(status).toBe(201);
  expect(created.warnings).toEqual([]);
  expect(created.connection).toMatchObject({
    kind: "api_key",
    accountId: fakeAccountIdOf(secretKey),
    status: "active",
    productIds: [productId],
    hasWebhookEndpoint: true,
  });
  const row = await rowOf(created.connection.id);
  const [endpoint] = [...stripe.endpoints.entries()];
  expect(endpoint?.[0]).toBe(row.webhookEndpointId ?? "");
  expect(endpoint?.[1]).toMatchObject({
    url: `http://localhost/v1/stripe/webhook/${row.id}`,
    enabledEvents: STRIPE_WEBHOOK_EVENTS,
    apiVersion: STRIPE_API_VERSION,
    isConnect: false,
  });
  const portal = stripe.portalConfigurations.get(row.billingPortalConfigurationId ?? "");
  expect(portal?.params.features).toMatchObject({
    subscription_update: { enabled: false },
    subscription_cancel: { enabled: true, mode: "at_period_end" },
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
  });
  const scope = { vendorId: owner.vendorId };
  expect(await harness.deps.secrets.open(harness.db, scope, row.secretEnc ?? "", connectionSecretAad(row, "key"))).toBe(
    secretKey,
  );
  expect(
    await harness.deps.secrets.open(harness.db, scope, row.webhookSecretEnc ?? "", connectionSecretAad(row, "webhook")),
  ).toBe(endpoint?.[1].secret ?? "");
  expect(JSON.stringify(row)).not.toContain(secretKey);
  expect(text).not.toContain(secretKey);
  expect(text).not.toContain(endpoint?.[1].secret ?? "whsec_");
  expect(JSON.stringify(harness.requestLogs)).not.toContain(secretKey);
  expect(await assignmentOf(owner.vendorId, productId, "test")).toBe(row.id);
  expect(await actionsOf(owner.vendorId)).toContain("stripe.connected");
});

test("a secret key connects with a warning and only restricted or secret keys of Stripe are accepted", async () => {
  const { owner } = await vendor();
  const { status, created } = await connect(owner, newKey("test", "sk"));
  expect(status).toBe(201);
  expect(created.warnings).toEqual(["secret_key"]);
  const publishable = await connect(owner, "pk_test_1234567890abcdef");
  expect(publishable.status).toBe(422);
  expect(publishable.json).toMatchObject({ code: "stripe_key_invalid" });
});

test("a key of the other mode is mode_mismatch in test and in live, and nothing is created on Stripe", async () => {
  const test = await vendor("test");
  const live = await vendor("live");
  const inTest = await connect(test.owner, newKey("live"));
  const inLive = await connect(live.owner, newKey("test"));
  expect([inTest.status, inLive.status]).toEqual([422, 422]);
  expect(inTest.json).toMatchObject({ code: "mode_mismatch" });
  expect(inLive.json).toMatchObject({ code: "mode_mismatch" });
  expect(stripe.endpoints.size).toBe(0);
  expect(stripe.keysSeen).toEqual([]);
});

test("a key Stripe rejects is stripe_key_invalid", async () => {
  const { owner } = await vendor();
  const secretKey = newKey("test");
  stripe.revoked.add(secretKey);
  const response = await connect(owner, secretKey);
  expect(response.status).toBe(422);
  expect(response.json).toMatchObject({ code: "stripe_key_invalid" });
});

test("missing permissions answer 422 with each resource and access and a prefilled form, and create nothing", async () => {
  const { owner } = await vendor();
  const secretKey = newKey("test");
  stripe.denied.set(secretKey, new Set(["/v1/refunds", "/v1/billing_portal/configurations", "/v1/disputes"]));
  const response = await connect(owner, secretKey);
  expect(response.status).toBe(422);
  const problem = response.json as { code: string; missing: unknown[]; formUrl: string };
  expect(problem.code).toBe("stripe_permissions_missing");
  expect(problem.missing).toEqual([
    { resource: "refunds", access: "write" },
    { resource: "billing_portal", access: "write" },
    { resource: "disputes", access: "read" },
  ]);
  expect(problem.formUrl).toStartWith("https://dashboard.stripe.com/test/apikeys/create?");
  expect(stripe.endpoints.size).toBe(0);
  expect(
    await harness.db.select().from(stripeConnections).where(eq(stripeConnections.vendorId, owner.vendorId)),
  ).toEqual([]);
});

test("one probe per resource covers the writes and reads of the store", async () => {
  const { owner } = await vendor();
  await connect(owner, newKey("test"));
  expect(stripe.probes.map((probe) => `${probe.method} ${probe.path}`).sort()).toEqual(
    [
      "GET /v1/charges",
      "GET /v1/disputes",
      "GET /v1/invoice_payments",
      "GET /v1/payment_intents",
      "POST /v1/billing_portal/configurations",
      "POST /v1/checkout/sessions",
      "POST /v1/customers",
      "POST /v1/invoiceitems",
      "POST /v1/invoices",
      "POST /v1/prices",
      "POST /v1/products",
      "POST /v1/refunds",
      "POST /v1/subscriptions",
      "POST /v1/webhook_endpoints",
    ].sort(),
  );
});

test("one test-mode account serves one test mode, test and live of the same account are allowed", async () => {
  const test = await vendor("test");
  const first = newKey("test");
  const second = newKey("test");
  const live = newKey("live");
  stripe.accounts.set(second, fakeAccountIdOf(first));
  stripe.accounts.set(live, fakeAccountIdOf(first));
  expect((await connect(test.owner, first)).status).toBe(201);
  const again = await connect(test.owner, second);
  expect(again.status).toBe(409);
  expect(again.json).toMatchObject({ code: "stripe_account_in_use" });
  const liveOwner = { ...test.owner, mode: "live" as const };
  expect((await connect(liveOwner, live)).status).toBe(201);
  expect(stripe.endpoints.size).toBe(2);
});

test("only the owner manages Stripe; admins and API keys do not", async () => {
  const { owner } = await vendor();
  const admin = { ...owner, role: "admin" as const };
  const apiKey = { ...owner, credential: "api_key" as const };
  for (const [principal, status] of [
    [admin, 403],
    [apiKey, 401],
  ] as const) {
    expect((await connect(principal, newKey("test"))).status).toBe(status);
    expect((await harness.request(principal, "GET", "/v1/stripe/connections")).status).toBe(status);
  }
  expect(stripe.keysSeen).toEqual([]);
});

test("a later connection only takes the products without one and the owner moves a product by hand", async () => {
  const { owner, ctx, productId } = await vendor();
  const first = (await connect(owner, newKey("test"))).created.connection;
  const otherProduct = fixtureId(ctx.random, "prod_");
  await makeProduct({ ...ctx, tenant: { ...ctx.tenant, productId: otherProduct } });
  const second = (await connect(owner, newKey("test"))).created.connection;
  expect(first.productIds).toEqual([productId]);
  expect(second.productIds).toEqual([otherProduct]);
  const moved = await harness.request(owner, "PUT", `/v1/stripe/assignments/${productId}`, {
    connectionId: second.id,
  });
  expect(moved.status).toBe(200);
  expect(await assignmentOf(owner.vendorId, productId, "test")).toBe(second.id);
  expect(await assignmentOf(owner.vendorId, productId, "live")).toBeNull();
  const cleared = await harness.request(owner, "DELETE", `/v1/stripe/assignments/${productId}`);
  expect(cleared.json).toEqual({ productId, mode: "test", connectionId: null });
  expect(await actionsOf(owner.vendorId)).toContain("product.updated");
  const listed = await harness.request(owner, "GET", "/v1/stripe/connections");
  const data = (listed.json as { data: Connection[] }).data;
  expect(new Map(data.map((item) => [item.id, item.productIds]))).toEqual(
    new Map([
      [second.id, [otherProduct]],
      [first.id, []],
    ]),
  );
});

test("a connection of another vendor or of the other mode cannot be assigned", async () => {
  const mine = await vendor();
  const other = await vendor();
  const theirs = (await connect(other.owner, newKey("test"))).created.connection;
  const live = (await connect({ ...mine.owner, mode: "live" }, newKey("live"))).created.connection;
  for (const connectionId of [theirs.id, live.id]) {
    const response = await harness.request(mine.owner, "PUT", `/v1/stripe/assignments/${mine.productId}`, {
      connectionId,
    });
    expect(response.status).toBe(404);
  }
});

test("test detects a revoked key: revoked, connection_error, and a notice with the live subscriptions", async () => {
  const { owner, ctx, productId } = await vendor();
  const secretKey = newKey("test");
  const { connection } = (await connect(owner, secretKey)).created;
  await liveSubscription(ctx, connection.id, 20);
  await liveSubscription(ctx, connection.id, 9);
  stripe.revoked.add(secretKey);
  const response = await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/test`);
  expect(response.status).toBe(200);
  expect(response.json).toMatchObject({ isWorking: false, connection: { status: "revoked" } });
  expect(await actionsOf(owner.vendorId)).toContain("stripe.connection_error");
  const [notice] = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, owner.vendorId), eq(notificationEvents.type, "stripe.connection_lost")));
  expect(notice?.data).toMatchObject({
    connectionId: connection.id,
    subscriptions: 2,
    firstUnsyncedEnd: addDays(harness.clock.now(), 9).toISOString(),
  });
  expect(await assignmentOf(owner.vendorId, productId, "test")).toBe(connection.id);
});

test("test marks missing permissions as error and a later good test restores it", async () => {
  const { owner } = await vendor();
  const secretKey = newKey("test");
  const { connection } = (await connect(owner, secretKey)).created;
  stripe.denied.set(secretKey, new Set(["/v1/refunds"]));
  const failing = await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/test`);
  expect(failing.json).toMatchObject({
    isWorking: false,
    missing: [{ resource: "refunds", access: "write" }],
    connection: { status: "error", lastError: "missing_permissions: refunds" },
  });
  stripe.denied.clear();
  const restored = await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/test`);
  expect(restored.json).toMatchObject({
    isWorking: true,
    missing: [],
    connection: { status: "active", lastError: null },
  });
});

test("a revocation found elsewhere marks the connection once and returns its products", async () => {
  const { owner, productId } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  const ref = { vendorId: owner.vendorId, mode: "test", id: connection.id };
  expect(await revokeStripeConnection(harness.deps, ref, "deauthorized")).toEqual([productId]);
  expect(await revokeStripeConnection(harness.deps, ref, "deauthorized")).toEqual([]);
  expect((await rowOf(connection.id)).status).toBe("revoked");
});

test("reconnect needs the same account, reseals the key and replaces the endpoint", async () => {
  const { owner } = await vendor();
  const firstKey = newKey("test");
  const { connection } = (await connect(owner, firstKey)).created;
  const before = await rowOf(connection.id);
  stripe.revoked.add(firstKey);
  await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/test`);
  const otherAccount = await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/reconnect`, {
    secretKey: newKey("test"),
  });
  expect(otherAccount.status).toBe(422);
  expect(otherAccount.json).toMatchObject({ code: "stripe_account_mismatch" });
  const rolled = newKey("test");
  stripe.accounts.set(rolled, connection.accountId);
  const response = await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/reconnect`, {
    secretKey: rolled,
  });
  expect(response.status).toBe(200);
  expect(response.json).toMatchObject({ authorizeUrl: null, connection: { id: connection.id, status: "active" } });
  const after = await rowOf(connection.id);
  expect(after.webhookEndpointId).not.toBe(before.webhookEndpointId);
  expect(stripe.endpoints.has(before.webhookEndpointId ?? "")).toBe(false);
  expect(stripe.endpoints.has(after.webhookEndpointId ?? "")).toBe(true);
  expect(
    await harness.deps.secrets.open(
      harness.db,
      { vendorId: owner.vendorId },
      after.secretEnc ?? "",
      connectionSecretAad(after, "key"),
    ),
  ).toBe(rolled);
  expect(response.text).not.toContain(rolled);
});

test("reconnect without a key reuses the stored one", async () => {
  const { owner } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  const response = await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/reconnect`, {});
  expect(response.status).toBe(200);
  expect(stripe.endpoints.size).toBe(1);
});

test("reconnecting with a secret key warns like connecting with one, and a restricted key does not", async () => {
  const { owner } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  const reconnect = async (kind: "rk" | "sk") => {
    const key = newKey("test", kind);
    stripe.accounts.set(key, connection.accountId);
    const response = await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/reconnect`, {
      secretKey: key,
    });
    return [response.status, (response.json as { warnings: string[] }).warnings];
  };
  expect(await reconnect("sk")).toEqual([200, ["secret_key"]]);
  expect(await reconnect("rk")).toEqual([200, []]);
});

test("disconnect without subscriptions deletes the endpoint, keeps the row without secrets and frees the products", async () => {
  const { owner, productId } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  const response = await harness.request(owner, "DELETE", `/v1/stripe/connections/${connection.id}`);
  expect(response.status).toBe(200);
  expect(response.json).toMatchObject({ status: "disconnected", hasWebhookEndpoint: false });
  const row = await rowOf(connection.id);
  expect([row.status, row.secretEnc, row.webhookSecretEnc, row.disconnectedAt]).toEqual([
    "disconnected",
    null,
    null,
    harness.clock.now(),
  ]);
  expect(stripe.endpoints.size).toBe(0);
  expect(await assignmentOf(owner.vendorId, productId, "test")).toBeNull();
  expect(await actionsOf(owner.vendorId)).toContain("stripe.disconnected");
  expect((await harness.request(owner, "DELETE", `/v1/stripe/connections/${connection.id}`)).status).toBe(404);
});

test("disconnect with live subscriptions is stripe_in_use with the list, and force needs the account typed", async () => {
  const { owner, ctx } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  const subscription = await liveSubscription(ctx, connection.id, 30);
  const blocked = await harness.request(owner, "DELETE", `/v1/stripe/connections/${connection.id}`);
  expect(blocked.status).toBe(409);
  expect(blocked.json).toMatchObject({ code: "stripe_in_use", subscriptions: [{ id: subscription.id }] });
  const unconfirmed = await harness.request(owner, "DELETE", `/v1/stripe/connections/${connection.id}?force=true`);
  expect(unconfirmed.status).toBe(400);
  expect(stripe.subscriptionUpdates).toEqual([]);
});

test("force cancels at period end on Stripe first, then disconnects and cancels the local subscriptions", async () => {
  const { owner, ctx } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  const subscription = await liveSubscription(ctx, connection.id, 30);
  const response = await harness.request(
    owner,
    "DELETE",
    `/v1/stripe/connections/${connection.id}?force=true&confirm=${connection.accountId}`,
  );
  expect(response.status).toBe(200);
  expect(stripe.subscriptionUpdates).toEqual([
    {
      account: connection.accountId,
      id: subscription.stripeSubscriptionId,
      params: { cancel_at_period_end: true },
      idempotencyKey: `${subscription.id}:disconnect`,
    },
  ]);
  const [local] = await harness.db.select().from(subscriptions).where(eq(subscriptions.id, subscription.id));
  expect([local?.status, local?.cancelAtPeriodEnd]).toEqual(["canceled", true]);
  expect(await actionsOf(owner.vendorId)).toContain("subscription.canceled");
});

test("force does not disconnect when Stripe fails one cancellation, and answers the list", async () => {
  const { owner, ctx } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  const kept = await liveSubscription(ctx, connection.id, 30);
  const failing = await liveSubscription(ctx, connection.id, 40);
  stripe.failing.set("updateSubscription", (id) => id === failing.stripeSubscriptionId);
  const response = await harness.request(
    owner,
    "DELETE",
    `/v1/stripe/connections/${connection.id}?force=true&confirm=${connection.accountId}`,
  );
  expect(response.status).toBe(503);
  expect(response.json).toMatchObject({ code: "stripe_unavailable", subscriptions: [{ id: failing.id }] });
  expect((await rowOf(connection.id)).status).toBe("active");
  expect(stripe.endpoints.size).toBe(1);
  const [local] = await harness.db.select().from(subscriptions).where(eq(subscriptions.id, kept.id));
  expect(local?.status).toBe("active");
});

test("disconnect asks for a fresh sign-in", async () => {
  const { owner } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  const stale = { ...owner, authenticatedAt: new Date(harness.clock.now().getTime() - 60 * 60 * 1000) };
  const response = await harness.request(stale, "DELETE", `/v1/stripe/connections/${connection.id}`);
  expect(response.json).toMatchObject({ code: "reauth_required" });
  expect((await rowOf(connection.id)).status).toBe("active");
});

async function connectPlatform(mode: "test" | "live") {
  const secretKey = `sk_${mode}_Platform${"p".repeat(20)}`;
  await setConnectPlatform(harness.deps, mode, JSON.stringify({ clientId: "ca_PlatformClient0001", secretKey }));
  return secretKey;
}

function stateOf(url: string): string {
  return new URL(url).searchParams.get("state") ?? "";
}

test("without a Connect platform, Connect is unavailable", async () => {
  await harness.db.delete(instanceSecrets);
  const { owner } = await vendor();
  const response = await harness.request(owner, "GET", "/v1/stripe/connect/start");
  expect(response.status).toBe(409);
  expect(response.json).toMatchObject({ code: "stripe_connect_unavailable" });
});

test("the operator sets the Connect platform: its endpoint listens to every account and is sealed", async () => {
  const secretKey = await connectPlatform("test");
  const [endpoint] = [...stripe.endpoints.values()];
  expect(endpoint).toMatchObject({ url: "http://localhost/v1/stripe/connect-webhook/test", isConnect: true });
  expect(endpoint?.enabledEvents).toContain("account.application.deauthorized");
  const rows = await harness.db.select().from(instanceSecrets);
  expect(JSON.stringify(rows)).not.toContain(secretKey);
  await expect(
    setConnectPlatform(harness.deps, "live", JSON.stringify({ clientId: "ca_x1234567", secretKey })),
  ).rejects.toThrow();
});

test("Connect: start, callback, portal configuration on the connected account and products assigned", async () => {
  await connectPlatform("test");
  const { owner, productId } = await vendor();
  const start = await harness.request(owner, "GET", "/v1/stripe/connect/start");
  expect(start.status).toBe(200);
  const url = new URL((start.json as { url: string }).url);
  expect([url.origin, url.searchParams.get("client_id"), url.searchParams.get("redirect_uri")]).toEqual([
    "https://connect.stripe.com",
    "ca_PlatformClient0001",
    "http://localhost/v1/stripe/connect/callback",
  ]);
  stripe.oauthCodes.set("ac_good", { accountId: "acct_connected01", livemode: false });
  const callback = await harness.request(
    owner,
    "GET",
    `/v1/stripe/connect/callback?code=ac_good&state=${encodeURIComponent(url.searchParams.get("state") ?? "")}`,
  );
  expect(callback.status).toBe(302);
  const location = new URL(callback.headers.get("location") ?? "");
  expect(location.pathname).toBe("/dashboard/sales/stripe");
  const id = location.searchParams.get("connected") ?? "";
  const row = await rowOf(id);
  expect(row).toMatchObject({ kind: "connect", accountId: "acct_connected01", secretEnc: null, status: "active" });
  expect(stripe.portalConfigurations.get(row.billingPortalConfigurationId ?? "")?.account).toBe("acct_connected01");
  expect(await assignmentOf(owner.vendorId, productId, "test")).toBe(id);
});

test("Connect rejects another person's state, a tampered state, an expired state and the other mode", async () => {
  await connectPlatform("test");
  const { owner } = await vendor();
  const other = await vendor();
  const state = stateOf(
    ((await harness.request(owner, "GET", "/v1/stripe/connect/start")).json as { url: string }).url,
  );
  const errorOf = async (who: TestPrincipal, code: string, value: string) => {
    const response = await harness.request(
      who,
      "GET",
      `/v1/stripe/connect/callback?code=${code}&state=${encodeURIComponent(value)}`,
    );
    return new URL(response.headers.get("location") ?? "").searchParams.get("error");
  };
  stripe.oauthCodes.set("ac_live", { accountId: "acct_live01", livemode: true });
  expect(await errorOf(other.owner, "ac_live", state)).toBe("stripe_oauth_failed");
  expect(await errorOf(owner, "ac_live", `${state}0`)).toBe("stripe_oauth_failed");
  expect(await errorOf(owner, "ac_live", state)).toBe("mode_mismatch");
  harness.clock.advance(11 * 60 * 1000);
  expect(await errorOf(owner, "ac_live", state)).toBe("stripe_oauth_failed");
  expect(
    await harness.db.select().from(stripeConnections).where(eq(stripeConnections.vendorId, owner.vendorId)),
  ).toEqual([]);
});

test("reconnecting a Connect connection authorizes again and needs the same account", async () => {
  await connectPlatform("test");
  const { owner } = await vendor();
  const start = (await harness.request(owner, "GET", "/v1/stripe/connect/start")).json as { url: string };
  stripe.oauthCodes.set("ac_first", { accountId: "acct_first01", livemode: false });
  const first = await harness.request(
    owner,
    "GET",
    `/v1/stripe/connect/callback?code=ac_first&state=${encodeURIComponent(stateOf(start.url))}`,
  );
  const id = new URL(first.headers.get("location") ?? "").searchParams.get("connected") ?? "";
  const reconnect = await harness.request(owner, "POST", `/v1/stripe/connections/${id}/reconnect`, {});
  const authorizeUrl = (reconnect.json as { authorizeUrl: string }).authorizeUrl;
  expect(authorizeUrl).toStartWith("https://connect.stripe.com/oauth/authorize?");
  stripe.oauthCodes.set("ac_other", { accountId: "acct_other01", livemode: false });
  const mismatch = await harness.request(
    owner,
    "GET",
    `/v1/stripe/connect/callback?code=ac_other&state=${encodeURIComponent(stateOf(authorizeUrl))}`,
  );
  expect(new URL(mismatch.headers.get("location") ?? "").searchParams.get("error")).toBe("stripe_account_mismatch");
  const withKey = await harness.request(owner, "POST", `/v1/stripe/connections/${id}/reconnect`, {
    secretKey: newKey("test"),
  });
  expect(withKey.status).toBe(400);
});

test("disconnecting a Connect connection deauthorizes the account", async () => {
  await connectPlatform("test");
  const { owner } = await vendor();
  const start = (await harness.request(owner, "GET", "/v1/stripe/connect/start")).json as { url: string };
  stripe.oauthCodes.set("ac_bye", { accountId: "acct_bye01", livemode: false });
  const done = await harness.request(
    owner,
    "GET",
    `/v1/stripe/connect/callback?code=ac_bye&state=${encodeURIComponent(stateOf(start.url))}`,
  );
  const id = new URL(done.headers.get("location") ?? "").searchParams.get("connected") ?? "";
  expect((await harness.request(owner, "DELETE", `/v1/stripe/connections/${id}`)).status).toBe(200);
  expect(stripe.deauthorized).toEqual(["acct_bye01"]);
});

test("two vendors share a Connect account: the first disconnect keeps the other active, the last one deauthorizes", async () => {
  await connectPlatform("test");
  const connectShared = async (owner: TestPrincipal, code: string) => {
    const start = (await harness.request(owner, "GET", "/v1/stripe/connect/start")).json as { url: string };
    stripe.oauthCodes.set(code, { accountId: "acct_shared01", livemode: false });
    const done = await harness.request(
      owner,
      "GET",
      `/v1/stripe/connect/callback?code=${code}&state=${encodeURIComponent(stateOf(start.url))}`,
    );
    return new URL(done.headers.get("location") ?? "").searchParams.get("connected") ?? "";
  };
  const first = await vendor();
  const second = await vendor();
  const firstId = await connectShared(first.owner, "ac_shared_a");
  const secondId = await connectShared(second.owner, "ac_shared_b");
  expect((await rowOf(secondId)).status).toBe("active");
  expect((await harness.request(first.owner, "DELETE", `/v1/stripe/connections/${firstId}`)).status).toBe(200);
  expect(stripe.deauthorized).toEqual([]);
  expect((await rowOf(firstId)).status).toBe("disconnected");
  expect((await rowOf(secondId)).status).toBe("active");
  expect((await harness.request(second.owner, "DELETE", `/v1/stripe/connections/${secondId}`)).status).toBe(200);
  expect(stripe.deauthorized).toEqual(["acct_shared01"]);
});

test("marquekey-admin stripe connect set reads the platform from the standard input", async () => {
  const { commands } = await import("./stripe-connections.admin.ts");
  const command = commands.find((candidate) => candidate.usage === "stripe connect set live");
  const out: string[] = [];
  await command?.run(harness.deps as never, ["stripe", "connect", "set", "live"], {
    out: (line) => out.push(line),
    err: () => {},
    stdin: async () =>
      JSON.stringify({ clientId: "ca_LivePlatform0001", secretKey: `sk_live_Platform${"q".repeat(20)}` }),
  });
  expect(out[0]).toStartWith("Stripe Connect is set up for live mode");
  expect([...stripe.endpoints.values()].map((endpoint) => endpoint.url)).toEqual([
    "http://localhost/v1/stripe/connect-webhook/live",
  ]);
});

async function switchesOf(ownerPrincipal: TestPrincipal, productId: string) {
  const response = await harness.request(ownerPrincipal, "GET", `/v1/store-settings/${productId}`);
  return response.json as { checkoutEnabled: boolean; paymentLinksEnabled: boolean; portalEnabled: boolean };
}

async function switchesOn(owner: TestPrincipal, productId: string) {
  const response = await harness.request(owner, "PATCH", `/v1/store-settings/${productId}`, {
    checkoutEnabled: true,
    paymentLinksEnabled: true,
    portalEnabled: true,
  });
  expect(response.status).toBe(200);
}

test("losing the connection turns checkout and payment links off and keeps the rest", async () => {
  const { owner, productId } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  await switchesOn(owner, productId);
  const ref = { vendorId: owner.vendorId, mode: "test", id: connection.id };
  await revokeStripeConnection(harness.deps, ref, "deauthorized");
  expect(await switchesOf(owner, productId)).toMatchObject({
    checkoutEnabled: false,
    paymentLinksEnabled: false,
    portalEnabled: true,
  });
});

test("a connection that loses a permission turns the Stripe switches off", async () => {
  const { owner, productId } = await vendor();
  const secretKey = newKey("test");
  const { connection } = (await connect(owner, secretKey)).created;
  await switchesOn(owner, productId);
  stripe.denied.set(secretKey, new Set(["/v1/refunds"]));
  await harness.request(owner, "POST", `/v1/stripe/connections/${connection.id}/test`);
  expect(await switchesOf(owner, productId)).toMatchObject({ checkoutEnabled: false, paymentLinksEnabled: false });
});

test("disconnecting turns the Stripe switches off", async () => {
  const { owner, productId } = await vendor();
  const { connection } = (await connect(owner, newKey("test"))).created;
  await switchesOn(owner, productId);
  expect((await harness.request(owner, "DELETE", `/v1/stripe/connections/${connection.id}`)).status).toBe(200);
  expect(await switchesOf(owner, productId)).toMatchObject({
    checkoutEnabled: false,
    paymentLinksEnabled: false,
    portalEnabled: true,
  });
});
