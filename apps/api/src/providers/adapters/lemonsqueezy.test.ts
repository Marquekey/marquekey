import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { addDays } from "@marquekey/platform/time";
import { ProviderApiError, ProviderSignatureError, type ProviderWebhookRequest } from "../../infra/providers.ts";
import { withPurchaseToken } from "../../provider-purchases/provider-purchases.service.ts";
import { LEMON_SQUEEZY_EVENTS, lemonSqueezyClient, lemonSqueezySignature } from "./lemonsqueezy.ts";
import { LEMON_SQUEEZY_SOURCES, LemonSqueezySandbox } from "./testing/lemonsqueezy.api.fake.ts";
import { type Delivery, FIXTURE_ORIGIN } from "./testing/sandbox.ts";

const NOW = new Date("2026-11-07T12:00:00.000Z");
const VECTOR = {
  secret: "marquekey-fixture-secret",
  body: '{"meta":{"event_name":"order_created"},"data":{"type":"orders","id":"1","attributes":{}}}',
  signature: "c775ac39ada90e5b35b3e6b00f153e4ca8a891fb5c28e92e466ff85c54a759b6",
};

function connected() {
  const sandbox = new LemonSqueezySandbox(() => NOW);
  const apiKey = sandbox.addAccount("sandbox");
  const client = lemonSqueezyClient(apiKey, sandbox.outbound);
  return { sandbox, apiKey, client };
}

async function withWebhook() {
  const setup = connected();
  const webhook = await setup.client.createWebhook("https://licenses.example.com/v1/providers/ppv_1/webhook");
  return { ...setup, webhook };
}

function incoming(delivery: Delivery, secret: string): ProviderWebhookRequest {
  return { body: delivery.body, header: (name) => delivery.headers[name.toLowerCase()], secret, now: NOW };
}

test("the fixtures say where they come from and are not recorded", () => {
  expect(FIXTURE_ORIGIN).toContain("not recorded");
  expect(LEMON_SQUEEZY_SOURCES.every((source) => source.startsWith("https://docs.lemonsqueezy.com/"))).toBe(true);
});

test("the signature is the hex HMAC-SHA256 of the raw body with the secret of the webhook", async () => {
  expect(lemonSqueezySignature(VECTOR.secret, VECTOR.body)).toBe(VECTOR.signature);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(VECTOR.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(VECTOR.body)));
  expect(signed.toString("hex")).toBe(VECTOR.signature);
  const { client } = connected();
  const header = (value: string) => (name: string) => (name === "x-signature" ? value : undefined);
  const event = client.verify({ body: VECTOR.body, header: header(VECTOR.signature), secret: VECTOR.secret, now: NOW });
  expect(event).toEqual({
    eventId: createHash("sha256").update(VECTOR.body).digest("hex"),
    type: "order_created",
    environment: null,
    object: { kind: "order", id: "1" },
  });
  const wrong = () =>
    client.verify({ body: `${VECTOR.body} `, header: header(VECTOR.signature), secret: VECTOR.secret, now: NOW });
  expect(wrong).toThrow(ProviderSignatureError);
  const missing = () => client.verify({ body: VECTOR.body, header: () => undefined, secret: VECTOR.secret, now: NOW });
  expect(missing).toThrow(ProviderSignatureError);
  const notJson = "not json";
  const garbage = () =>
    client.verify({
      body: notJson,
      header: header(lemonSqueezySignature(VECTOR.secret, notJson)),
      secret: VECTOR.secret,
      now: NOW,
    });
  expect(garbage).toThrow(ProviderSignatureError);
});

test("every event of a complete subscription purchase gives the first order as purchaseRef", async () => {
  const { sandbox, client, webhook } = await withWebhook();
  const purchase = sandbox.buy({ externalRef: sandbox.product(false), perpetual: false, email: "ada@example.com" });
  const deliveries = [
    ...purchase.created(),
    ...purchase.renewed(),
    ...purchase.refunded(false),
    ...purchase.canceled(),
  ];
  const refs: (string | null)[] = [];
  const types: string[] = [];
  for (const delivery of deliveries) {
    const event = client.verify(incoming(delivery, webhook?.secret ?? ""));
    expect(event.environment).toBe("sandbox");
    types.push(event.type);
    refs.push(event.object ? await client.purchaseRef(event.object) : null);
  }
  expect(types).toEqual([
    "order_created",
    "subscription_created",
    "subscription_payment_success",
    "subscription_payment_success",
    "subscription_updated",
    "subscription_payment_refunded",
    "subscription_cancelled",
    "subscription_updated",
  ]);
  expect(refs).toEqual([
    purchase.purchaseRef,
    purchase.purchaseRef,
    null,
    purchase.purchaseRef,
    purchase.purchaseRef,
    purchase.purchaseRef,
    purchase.purchaseRef,
    purchase.purchaseRef,
  ]);
  const perpetual = sandbox.buy({ externalRef: sandbox.product(true), perpetual: true, email: "bo@example.com" });
  for (const delivery of [...perpetual.created(), ...perpetual.refunded(true)]) {
    const event = client.verify(incoming(delivery, webhook?.secret ?? ""));
    expect(event.object && (await client.purchaseRef(event.object))).toBe(perpetual.purchaseRef);
  }
});

test("the read of a purchase maps to its terms with the token of the checkout", async () => {
  const { sandbox, client, webhook } = await withWebhook();
  const variant = sandbox.product(false);
  const checkout = withPurchaseToken(
    "lemonsqueezy",
    `https://acme.lemonsqueezy.com/checkout/buy/${variant}`,
    "ord_1.sig",
  );
  const token = new URL(checkout).searchParams.get("checkout[custom][mk]") ?? undefined;
  expect(token).toBe("ord_1.sig");
  const purchase = sandbox.buy({
    externalRef: variant,
    perpetual: false,
    email: "ada@example.com",
    quantity: 3,
    token,
  });
  const [order] = purchase.created();
  const event = client.verify(incoming(order as Delivery, webhook?.secret ?? ""));
  const current = await client.fetchCurrent(event.object ?? { kind: "order", id: "0" });
  const terms = client.mapToTerms(current);
  expect(terms).toMatchObject({
    externalRef: variant,
    quantity: 3,
    isPaid: true,
    buyer: { email: "ada@example.com", name: "Ada Buyer" },
    amount: 8_700,
    currency: "USD",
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
  const refunded = client.mapToTerms(await client.fetchCurrent(event.object ?? { kind: "order", id: "0" }));
  expect(refunded).toMatchObject({ refundedAmount: 8_700, isFullyRefunded: true });
  purchase.hide();
  expect(await client.fetchCurrent(event.object ?? { kind: "order", id: "0" })).toBeNull();
});

test("the connection reads the account, registers one webhook per store and deletes it", async () => {
  const { sandbox, client, webhook } = await withWebhook();
  expect(await client.readAccount()).toEqual({ label: "Acme Store", environment: "sandbox" });
  expect(webhook?.secret.length).toBeGreaterThanOrEqual(30);
  const created = sandbox.requests.find((request) => request.method === "POST");
  expect(created?.url.pathname).toBe("/v1/webhooks");
  expect(created?.headers.get("accept")).toBe("application/vnd.api+json");
  expect(created?.headers.get("content-type")).toBe("application/vnd.api+json");
  expect(created?.headers.get("authorization")).toStartWith("Bearer ls_fixture_");
  expect(created?.body).toMatchObject({
    data: {
      type: "webhooks",
      attributes: {
        url: "https://licenses.example.com/v1/providers/ppv_1/webhook",
        events: LEMON_SQUEEZY_EVENTS,
        secret: webhook?.secret,
        test_mode: true,
      },
      relationships: { store: { data: { type: "stores" } } },
    },
  });
  await client.deleteWebhook(webhook?.id ?? "");
  expect(sandbox.webhooks.size).toBe(0);
  await client.deleteWebhook(webhook?.id ?? "");
  const live = new LemonSqueezySandbox(() => NOW);
  expect(await lemonSqueezyClient(live.addAccount("production"), live.outbound).readAccount()).toMatchObject({
    environment: "production",
  });
});

test("the catalog, the cancellation, the portal and the recent purchases go through the API", async () => {
  const { sandbox, client } = await withWebhook();
  const variant = sandbox.product(false);
  expect(await client.listCatalog()).toEqual([
    { ref: variant, name: "Pro (Monthly)", interval: "P1M", amount: 2_900, currency: null },
  ]);
  const purchase = sandbox.buy({ externalRef: variant, perpetual: false, email: "ada@example.com" });
  const subscriptionId = purchase.subscriptionId ?? "";
  expect(await client.listRecent(addDays(NOW, -1))).toEqual([
    { kind: "order", id: purchase.purchaseRef },
    { kind: "subscription", id: subscriptionId },
  ]);
  expect(await client.listRecent(addDays(NOW, 1))).toEqual([]);
  expect(await client.customerPortalUrl({ customerId: "1", subscriptionId })).toStartWith(
    "https://my-store.lemonsqueezy.com/billing",
  );
  await client.cancelSubscription(subscriptionId);
  expect(sandbox.canceledSubscriptions).toEqual([subscriptionId]);
});

test("a rejected key, an unreachable API and a missing object are told apart", async () => {
  const sandbox = new LemonSqueezySandbox(() => NOW);
  const rejected = await lemonSqueezyClient("nope", sandbox.outbound)
    .readAccount()
    .catch((error: unknown) => error);
  expect(rejected).toBeInstanceOf(ProviderApiError);
  expect((rejected as ProviderApiError).status).toBe(401);
  const client = lemonSqueezyClient(sandbox.addAccount("sandbox"), sandbox.outbound);
  expect(await client.fetchCurrent({ kind: "order", id: "999999999" })).toBeNull();
  sandbox.unavailable = true;
  const down = await client.fetchCurrent({ kind: "order", id: "1" }).catch((error: unknown) => error);
  expect((down as ProviderApiError).status).toBe(503);
});
