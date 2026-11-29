import { expect, test } from "bun:test";
import { addDays } from "@marquekey/platform/time";
import { ProviderApiError, ProviderSignatureError, type ProviderWebhookRequest } from "../../infra/providers.ts";
import { withPurchaseToken } from "../../provider-purchases/provider-purchases.service.ts";
import { POLAR_API_VERSION, POLAR_EVENTS, polarClient, polarSignature, polarSigningKeys } from "./polar.ts";
import { POLAR_SOURCES, PolarSandbox } from "./testing/polar.api.fake.ts";
import { type Delivery, FIXTURE_ORIGIN } from "./testing/sandbox.ts";

const NOW = new Date("2026-11-07T12:00:00.000Z");
const VECTOR = {
  secret: "whsec_bWFycXVla2V5IGZpeHR1cmUga2V5IDAxMjM0NTY3ODk=",
  id: "msg_fixture",
  timestamp: "1762000000",
  body: '{"type":"order.paid","data":{"id":"x"}}',
  standard: "xeS+ZGl1UOIia5uySvQYABOFu57RfCgOoKDu5dMUp5s=",
  legacy: "n0Ex2R+2k0Truil5HAoyX07hb93r5HZiD+Sw+IEn5LE=",
};

function connected(environment: "sandbox" | "production" = "sandbox") {
  const sandbox = new PolarSandbox(() => NOW);
  const apiKey = sandbox.addAccount(environment);
  return { sandbox, apiKey, client: polarClient(apiKey, sandbox.outbound) };
}

async function withWebhook() {
  const setup = connected();
  const webhook = await setup.client.createWebhook("https://licenses.example.com/v1/providers/ppv_1/webhook");
  return { ...setup, webhook };
}

function incoming(delivery: Delivery, secret: string, now = NOW): ProviderWebhookRequest {
  return { body: delivery.body, header: (name) => delivery.headers[name.toLowerCase()], secret, now };
}

function vectorRequest(signature: string, now = new Date(Number(VECTOR.timestamp) * 1000)): ProviderWebhookRequest {
  const headers: Record<string, string> = {
    "webhook-id": VECTOR.id,
    "webhook-timestamp": VECTOR.timestamp,
    "webhook-signature": signature,
  };
  return { body: VECTOR.body, header: (name) => headers[name], secret: VECTOR.secret, now };
}

test("the fixtures say where they come from and are not recorded", () => {
  expect(FIXTURE_ORIGIN).toContain("not recorded");
  expect(POLAR_SOURCES.length).toBeGreaterThan(5);
});

test("Standard Webhooks and the older Polar HMAC both verify with the same secret", async () => {
  const [standard, legacy] = polarSigningKeys(VECTOR.secret);
  expect(polarSignature(standard as Buffer, VECTOR.id, VECTOR.timestamp, VECTOR.body)).toBe(VECTOR.standard);
  expect(polarSignature(legacy as Buffer, VECTOR.id, VECTOR.timestamp, VECTOR.body)).toBe(VECTOR.legacy);
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(VECTOR.secret.slice("whsec_".length), "base64"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const content = new TextEncoder().encode(`${VECTOR.id}.${VECTOR.timestamp}.${VECTOR.body}`);
  expect(Buffer.from(await crypto.subtle.sign("HMAC", key, content)).toString("base64")).toBe(VECTOR.standard);
  const { client } = connected();
  expect(client.verify(vectorRequest(`v1,${VECTOR.standard}`))).toEqual({
    eventId: VECTOR.id,
    type: "order.paid",
    environment: null,
    object: { kind: "order", id: "x" },
  });
  expect(client.verify(vectorRequest(`v1a,abc v1,${VECTOR.legacy}`)).eventId).toBe(VECTOR.id);
  expect(() => client.verify(vectorRequest(`v1,${VECTOR.standard.replace("x", "y")}`))).toThrow(ProviderSignatureError);
  expect(() => client.verify(vectorRequest(VECTOR.standard))).toThrow(ProviderSignatureError);
  const late = new Date((Number(VECTOR.timestamp) + 301) * 1000);
  expect(() => client.verify(vectorRequest(`v1,${VECTOR.standard}`, late))).toThrow(ProviderSignatureError);
  const early = new Date((Number(VECTOR.timestamp) - 301) * 1000);
  expect(() => client.verify(vectorRequest(`v1,${VECTOR.standard}`, early))).toThrow(ProviderSignatureError);
});

test("every event of a complete subscription purchase gives the subscription as purchaseRef", async () => {
  const { sandbox, client, webhook } = await withWebhook();
  const purchase = sandbox.buy({ externalRef: sandbox.product(false), perpetual: false, email: "ada@example.com" });
  const deliveries = [
    ...purchase.created(),
    ...purchase.renewed(),
    ...purchase.refunded(false),
    ...purchase.canceled(),
  ];
  const seen: [string, string | null][] = [];
  for (const delivery of deliveries) {
    const event = client.verify(incoming(delivery, webhook?.secret ?? ""));
    seen.push([event.type, event.object ? await client.purchaseRef(event.object) : null]);
  }
  const ref = purchase.purchaseRef;
  expect(seen).toEqual([
    ["subscription.created", ref],
    ["order.created", null],
    ["order.paid", ref],
    ["subscription.active", ref],
    ["subscription.cycled", null],
    ["subscription.updated", ref],
    ["order.created", null],
    ["order.paid", ref],
    ["order.updated", ref],
    ["order.refunded", ref],
    ["subscription.updated", ref],
    ["subscription.canceled", ref],
  ]);
  const perpetual = sandbox.buy({ externalRef: sandbox.product(true), perpetual: true, email: "bo@example.com" });
  for (const delivery of [...perpetual.created(), ...perpetual.refunded(true)]) {
    const event = client.verify(incoming(delivery, webhook?.secret ?? ""));
    if (event.object) {
      expect(await client.purchaseRef(event.object)).toBe(perpetual.purchaseRef);
    }
  }
});

test("the read of a purchase maps to its terms with the token of the checkout link", async () => {
  const { sandbox, client } = await withWebhook();
  const product = sandbox.product(false);
  const checkout = withPurchaseToken("polar", "https://buy.polar.sh/polar_cl_fixture", "ord_1.sig");
  const token = new URL(checkout).searchParams.get("reference_id") ?? undefined;
  expect(token).toBe("ord_1.sig");
  const purchase = sandbox.buy({
    externalRef: product,
    perpetual: false,
    email: "ada@example.com",
    quantity: 3,
    token,
  });
  const object = { kind: "subscription", id: purchase.purchaseRef };
  const terms = client.mapToTerms(await client.fetchCurrent(object));
  expect(terms).toMatchObject({
    externalRef: product,
    quantity: 3,
    isPaid: true,
    buyer: { email: "ada@example.com", name: "Ada Buyer" },
    amount: 8_700,
    currency: "usd",
    refundedAmount: 0,
    isFullyRefunded: false,
    isDisputed: false,
    token: "ord_1.sig",
    subscription: {
      id: purchase.subscriptionId,
      status: "active",
      periodEnd: addDays(NOW, 30),
      cancelAtPeriodEnd: false,
    },
  });
  purchase.refunded(true);
  purchase.disputed();
  const later = client.mapToTerms(await client.fetchCurrent(object));
  expect(later).toMatchObject({ refundedAmount: 8_700, isFullyRefunded: true, isDisputed: true });
  sandbox.disputesForbidden = true;
  expect(client.mapToTerms(await client.fetchCurrent(object)).isDisputed).toBe(false);
  purchase.hide();
  expect(await client.fetchCurrent(object)).toBeNull();
});

test("the environment comes from the API that accepts the token and every request pins the version", async () => {
  const { sandbox, client, webhook } = await withWebhook();
  expect(await client.readAccount()).toEqual({ label: "Acme Inc", environment: "sandbox" });
  const [probe, second] = sandbox.requests;
  expect([probe?.url.origin, second?.url.origin]).toEqual(["https://api.polar.sh", "https://sandbox-api.polar.sh"]);
  expect(sandbox.requests.every((request) => request.headers.get("polar-version") === POLAR_API_VERSION)).toBe(true);
  const created = sandbox.requests.find((request) => request.method === "POST");
  expect(created?.url.href).toBe("https://sandbox-api.polar.sh/v1/webhooks/endpoints");
  expect(created?.body).toEqual({
    url: "https://licenses.example.com/v1/providers/ppv_1/webhook",
    format: "raw",
    events: POLAR_EVENTS,
    api_version: POLAR_API_VERSION,
  });
  expect(webhook?.secret).toStartWith("whsec_");
  await client.deleteWebhook(webhook?.id ?? "");
  expect(sandbox.endpoints.size).toBe(0);
  await client.deleteWebhook(webhook?.id ?? "");
  const production = connected("production");
  expect(await production.client.readAccount()).toMatchObject({ environment: "production" });
  expect(production.sandbox.requests.map((request) => request.url.origin)).toEqual([
    "https://api.polar.sh",
    "https://api.polar.sh",
  ]);
});

test("the catalog, the cancellation, the portal and the recent purchases go through the API", async () => {
  const { sandbox, client } = await withWebhook();
  const product = sandbox.product(false);
  expect(await client.listCatalog()).toEqual([
    { ref: product, name: "Pro Monthly", interval: "P1M", amount: 2_900, currency: "usd" },
  ]);
  const purchase = sandbox.buy({ externalRef: product, perpetual: false, email: "ada@example.com" });
  const once = sandbox.buy({ externalRef: sandbox.product(true), perpetual: true, email: "bo@example.com" });
  expect(await client.listRecent(addDays(NOW, -1))).toEqual([
    { kind: "subscription", id: purchase.purchaseRef },
    { kind: "order", id: once.purchaseRef },
  ]);
  expect(await client.customerPortalUrl({ customerId: "cus_1", subscriptionId: purchase.purchaseRef })).toContain(
    "customer_session_token=",
  );
  expect(sandbox.sessions).toEqual(["cus_1"]);
  await client.cancelSubscription(purchase.purchaseRef);
  expect(sandbox.canceledSubscriptions).toEqual([purchase.purchaseRef]);
});

test("a token of no environment, an unreachable API and a missing object are told apart", async () => {
  const sandbox = new PolarSandbox(() => NOW);
  const rejected = await polarClient("polar_oat_nope", sandbox.outbound)
    .readAccount()
    .catch((error: unknown) => error);
  expect((rejected as ProviderApiError).status).toBe(401);
  const client = polarClient(sandbox.addAccount("sandbox"), sandbox.outbound);
  expect(await client.fetchCurrent({ kind: "order", id: "00000000-0000-4000-8000-000000000000" })).toBeNull();
  sandbox.unavailable = true;
  const down = await polarClient(sandbox.addAccount("sandbox"), sandbox.outbound)
    .readAccount()
    .catch((error: unknown) => error);
  expect(down).toBeInstanceOf(ProviderApiError);
  expect((down as ProviderApiError).status).toBe(503);
});
