import { expect, test } from "bun:test";
import { addDays } from "@marquekey/platform/time";
import { ProviderApiError, ProviderSignatureError } from "../../infra/providers.ts";
import { PADDLE_EVENTS, paddleClient, paddleSignature } from "./paddle.ts";
import { PaddleApiFake } from "./testing/paddle.api.fake.ts";
import { PADDLE_FIXTURE_ORIGIN, signedPaddle } from "./testing/paddle.fixtures.ts";

const AT = new Date("2026-11-07T12:00:00.000Z");
const MONTH = { interval: "month", frequency: 1 } as const;
const SECRET = "pdl_ntfset_01kdxvectorsecret0000000000_marquekeyTestVectorSecret00000";
const VECTOR_BODY =
  '{"event_id":"evt_01kdxvector000000000000000","event_type":"transaction.completed","occurred_at":"2026-01-01T00:00:00.000000Z","notification_id":"ntf_01kdxvector000000000000000","data":{"id":"txn_01kdxvector000000000000000","subscription_id":null}}';
const VECTOR_TS = 1_767_225_600;
const VECTOR_H1 = "dc632652e51e011f28164d2a0400957cb16d8448f5d041a884f5c32d6fd36a8f";

function world(environment: "sandbox" | "production" = "sandbox", options = {}) {
  const api = new PaddleApiFake();
  const key = api.key(environment, options);
  return { api, key, client: paddleClient(key, api.outbound) };
}

function verifyWith(header: string | undefined, body: string, now: Date, secret = SECRET) {
  const { client } = world();
  return client.verify({
    body,
    header: (name) => (name === "paddle-signature" ? header : undefined),
    secret,
    now,
  });
}

async function webCryptoSignature(secret: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}:${body}`));
  return Buffer.from(signature).toString("hex");
}

test("the signature is the HMAC-SHA256 of ts:body with the secret, checked against a vector computed with openssl", () => {
  expect(paddleSignature(SECRET, VECTOR_TS, VECTOR_BODY)).toBe(VECTOR_H1);
  const event = verifyWith(`ts=${VECTOR_TS};h1=${VECTOR_H1}`, VECTOR_BODY, new Date(VECTOR_TS * 1000));
  expect(event).toEqual({
    eventId: "evt_01kdxvector000000000000000",
    type: "transaction.completed",
    environment: null,
    object: { kind: "transaction", id: "txn_01kdxvector000000000000000" },
  });
});

test("a body signed with WebCrypto verifies byte for byte, with spaces and a second h1 of a rotation", async () => {
  const body =
    '{\n  "event_id": "evt_01kdxwebcrypto0000000000000",\n  "event_type": "customer.updated",\n  "occurred_at": "2026-11-07T12:00:00.000000Z",\n  "data": {"id": "ctm_01kdxwebcrypto0000000000000"}\n}';
  const ts = Math.floor(AT.getTime() / 1000);
  const h1 = await webCryptoSignature(SECRET, ts, body);
  expect(verifyWith(`ts=${ts};h1=${h1}`, body, AT)).toMatchObject({ object: null, environment: null });
  expect(verifyWith(`ts=${ts};h1=${"0".repeat(64)};h1=${h1}`, body, AT).eventId).toBe(
    "evt_01kdxwebcrypto0000000000000",
  );
  expect(verifyWith(` ts=${ts} ; h1=${h1} `, body, AT).type).toBe("customer.updated");
});

test("a changed body, another secret, a stale or future timestamp or a malformed header never verify", async () => {
  const ts = Math.floor(AT.getTime() / 1000);
  const h1 = paddleSignature(SECRET, ts, VECTOR_BODY);
  const rejected = [
    () => verifyWith(`ts=${ts};h1=${h1}`, `${VECTOR_BODY} `, AT),
    () => verifyWith(`ts=${ts};h1=${h1}`, VECTOR_BODY, AT, `${SECRET}x`),
    () => verifyWith(`ts=${ts};h1=${h1.toUpperCase()}`, VECTOR_BODY, AT),
    () => verifyWith(`ts=${ts};h1=${h1}`, VECTOR_BODY, new Date(AT.getTime() + 301_000)),
    () => verifyWith(`ts=${ts};h1=${h1}`, VECTOR_BODY, new Date(AT.getTime() - 301_000)),
    () => verifyWith(`h1=${h1}`, VECTOR_BODY, AT),
    () => verifyWith(`ts=${ts};ts=${ts};h1=${h1}`, VECTOR_BODY, AT),
    () => verifyWith(`ts=${ts}.5;h1=${h1}`, VECTOR_BODY, AT),
    () => verifyWith(undefined, VECTOR_BODY, AT),
    () => verifyWith(`ts=${ts};v1=${h1}`, VECTOR_BODY, AT),
  ];
  for (const attempt of rejected) {
    expect(attempt).toThrow(ProviderSignatureError);
  }
  expect(verifyWith(`ts=${ts};h1=${h1}`, VECTOR_BODY, new Date(AT.getTime() + 300_000)).eventId).toBeTruthy();
  const notJson = "not json";
  expect(() => verifyWith(`ts=${ts};h1=${paddleSignature(SECRET, ts, notJson)}`, notJson, AT)).toThrow(
    ProviderSignatureError,
  );
});

test("every event of a complete purchase, from documented fixtures, gives the same purchaseRef", async () => {
  expect(PADDLE_FIXTURE_ORIGIN.recordedFromSandbox).toBe(false);
  const { api, client } = world();
  const price = api.price({ name: "Monthly", amount: 2_900, cycle: MONTH }, AT);
  const purchase = api.checkout({ price, email: "ada@example.com", name: "Ada", at: AT });
  const renewal = purchase.renew(purchase.periodEnd());
  const refund = purchase.adjust("refund", 500, addDays(AT, 40), renewal[0]?.data.id as string);
  const approved = purchase.approve(refund.adjustment, addDays(AT, 41));
  const canceled = purchase.changeSubscription(
    { status: "canceled", period: null, canceledAt: addDays(AT, 50) },
    "subscription.canceled",
    addDays(AT, 50),
  );
  const events = [...purchase.events, ...renewal, refund.event, approved, canceled];
  const refs = new Set<string | null>();
  const types: string[] = [];
  for (const event of events) {
    const signed = signedPaddle(SECRET, event, AT);
    const verified = client.verify({
      body: signed.body,
      header: (name) => (name === "paddle-signature" ? signed.signature : undefined),
      secret: SECRET,
      now: AT,
    });
    expect(verified.eventId).toBe(event.event_id);
    if (verified.object === null) {
      continue;
    }
    types.push(verified.type);
    refs.add(await client.purchaseRef(verified.object));
  }
  expect(types).toEqual([
    "subscription.created",
    "transaction.completed",
    "transaction.completed",
    "subscription.updated",
    "adjustment.created",
    "adjustment.updated",
    "subscription.canceled",
  ]);
  expect([...refs]).toEqual([purchase.subscriptionId]);
  const recent = await client.listRecent(addDays(AT, -1));
  expect(new Set(await Promise.all(recent.map((object) => client.purchaseRef(object))))).toEqual(
    new Set([purchase.subscriptionId]),
  );
  const oneTime = api.checkout({
    price: api.price({ name: "Lifetime", amount: 19_900, cycle: null }, AT),
    email: "bob@example.com",
    at: AT,
  });
  const oneTimeRefund = oneTime.adjust("refund", null, AT);
  const oneTimeRefs = await Promise.all(
    [...oneTime.events, oneTimeRefund.event, oneTime.approve(oneTimeRefund.adjustment, AT)]
      .map((event) => {
        const signed = signedPaddle(SECRET, event, AT);
        return client.verify({ body: signed.body, header: () => signed.signature, secret: SECRET, now: AT }).object;
      })
      .flatMap((object) => (object ? [client.purchaseRef(object)] : [])),
  );
  expect(new Set(oneTimeRefs)).toEqual(new Set([oneTime.transactionId]));
});

test("the terms read the price, the quantity, the buyer, the amount and only the mk token of the custom data", async () => {
  const { api, client } = world();
  const price = api.price({ name: "Monthly", amount: 2_900, cycle: MONTH }, AT);
  const purchase = api.checkout({
    price,
    email: "ada@example.com",
    name: "Ada Buyer",
    quantity: 3,
    customData: { mk: "ord_x.signature", targetLicenseId: "lic_raw", instance: "jkt_raw" },
    at: AT,
  });
  const terms = client.mapToTerms(await client.fetchCurrent({ kind: "subscription", id: purchase.purchaseRef }));
  expect(terms).toMatchObject({
    externalRef: price.id,
    quantity: 3,
    isPaid: true,
    purchasedAt: AT,
    buyer: { email: "ada@example.com", name: "Ada Buyer" },
    amount: 9_570,
    currency: "USD",
    refundedAmount: 0,
    isFullyRefunded: false,
    isDisputed: false,
    token: "ord_x.signature",
    subscription: {
      id: purchase.subscriptionId,
      customerId: purchase.subscription.customer_id,
      status: "active",
      periodEnd: purchase.periodEnd(),
      cancelAtPeriodEnd: false,
    },
  });
  const raw = api.checkout({ price, email: "eve@example.com", customData: { targetLicenseId: "lic_raw" }, at: AT });
  expect(client.mapToTerms(await client.fetchCurrent({ kind: "subscription", id: raw.purchaseRef })).token).toBe(
    undefined,
  );
  const numeric = api.checkout({ price, email: "num@example.com", customData: { mk: 12 }, at: AT });
  expect(client.mapToTerms(await client.fetchCurrent({ kind: "subscription", id: numeric.purchaseRef })).token).toBe(
    undefined,
  );
});

test("a refund counts only once Paddle approves it, a chargeback disputes and a renewal reads the latest payment", async () => {
  const { api, client } = world();
  const purchase = api.checkout({
    price: api.price({ name: "Lifetime", amount: 10_000, cycle: null }, AT),
    email: "ada@example.com",
    at: AT,
  });
  const read = async () =>
    client.mapToTerms(await client.fetchCurrent({ kind: "transaction", id: purchase.purchaseRef }));
  const refund = purchase.adjust("refund", null, AT);
  expect(await read()).toMatchObject({ amount: 11_000, refundedAmount: 0, isFullyRefunded: false, subscription: null });
  purchase.approve(refund.adjustment, AT);
  expect(await read()).toMatchObject({ refundedAmount: 11_000, isFullyRefunded: true });
  purchase.adjust("chargeback", null, AT);
  expect((await read()).isDisputed).toBe(true);
  const subscription = api.checkout({
    price: api.price({ name: "Monthly", amount: 1_000, cycle: MONTH }, AT),
    email: "sub@example.com",
    at: AT,
  });
  const renewedAt = subscription.periodEnd();
  subscription.renew(renewedAt);
  const partial = subscription.adjust("refund", 400, AT);
  subscription.approve(partial.adjustment, AT);
  const terms = client.mapToTerms(await client.fetchCurrent({ kind: "subscription", id: subscription.purchaseRef }));
  expect(terms).toMatchObject({ amount: 1_100, refundedAmount: 400, isFullyRefunded: false, purchasedAt: AT });
  expect(terms.subscription?.periodEnd).toEqual(subscription.periodEnd());
});

test("a trial of 0 is paid and ends with the trial, a purchase Paddle does not show is null", async () => {
  const { api, client } = world();
  const price = api.price(
    { name: "Monthly", amount: 1_000, cycle: MONTH, trial: { interval: "day", frequency: 14 } },
    AT,
  );
  const purchase = api.checkout({ price, email: "trial@example.com", at: AT, trial: true });
  const terms = client.mapToTerms(await client.fetchCurrent({ kind: "subscription", id: purchase.purchaseRef }));
  expect(terms).toMatchObject({
    isPaid: true,
    amount: 0,
    subscription: { status: "trialing", periodEnd: addDays(AT, 14) },
  });
  api.hidden.add(purchase.purchaseRef);
  expect(await client.fetchCurrent({ kind: "subscription", id: purchase.purchaseRef })).toBeNull();
  expect(await client.fetchCurrent({ kind: "customer", id: "ctm_01kdx" })).toBeNull();
  expect(await client.purchaseRef({ kind: "customer", id: "ctm_01kdx" })).toBeNull();
});

test("a subscription with more transactions than a page reads every page and refuses a next page outside the API", async () => {
  const { api, client } = world();
  const purchase = api.checkout({
    price: api.price({ name: "Monthly", amount: 1_000, cycle: MONTH }, AT),
    email: "long@example.com",
    at: AT,
  });
  for (let index = 0; index < 34; index++) {
    purchase.renew(purchase.periodEnd());
  }
  const terms = client.mapToTerms(await client.fetchCurrent({ kind: "subscription", id: purchase.purchaseRef }));
  expect(terms.subscription?.periodEnd).toEqual(purchase.periodEnd());
  const pages = api.requests.filter((request) => request.url.pathname === "/transactions");
  expect(pages).toHaveLength(2);
  expect(pages[0]?.url.searchParams.get("subscription_id")).toBe(purchase.subscriptionId);
  expect(pages[0]?.url.searchParams.get("status")).toBe("paid,completed");
  const forged = new PaddleApiFake();
  const key = forged.key("sandbox");
  forged.outbound.fetch = async () =>
    new Response(
      JSON.stringify({ data: [], meta: { pagination: { next: "https://evil.example/events", has_more: true } } }),
      { status: 200 },
    );
  await expect(paddleClient(key, forged.outbound).listRecent(AT)).rejects.toThrow(ProviderApiError);
});

test("an id that is not a Paddle id never reaches a path of the API", async () => {
  const { api, client } = world();
  await expect(client.fetchCurrent({ kind: "transaction", id: "../notification-settings" })).rejects.toThrow(
    ProviderApiError,
  );
  await expect(client.cancelSubscription("sub_1/../../x")).rejects.toThrow(ProviderApiError);
  expect(api.requests).toEqual([]);
});

test("the account reads the API root with Bearer and Paddle-Version and refuses keys without the reads it needs", async () => {
  const sandbox = world("sandbox");
  expect(await sandbox.client.readAccount()).toEqual({ label: "Acme Paddle", environment: "sandbox" });
  const [request] = sandbox.api.requests;
  expect(request?.url.toString()).toBe("https://sandbox-api.paddle.com/");
  const live = world("production");
  expect(await live.client.readAccount()).toEqual({ label: "Acme Paddle", environment: "production" });
  expect(live.api.requests[0]?.url.origin).toBe("https://api.paddle.com");
  const limited = world("sandbox", { permissions: ["transaction.read", "subscription.read", "customer.read"] });
  await expect(limited.client.readAccount()).rejects.toMatchObject({ status: 403 });
  const writes = world("sandbox", {
    permissions: ["transaction.write", "subscription.write", "customer.write", "adjustment.write"],
  });
  expect((await writes.client.readAccount()).environment).toBe("sandbox");
  const unknown = paddleClient("pdl_sdbx_apikey_unknown", sandbox.api.outbound);
  await expect(unknown.readAccount()).rejects.toMatchObject({ status: 403 });
  sandbox.api.unavailable = true;
  await expect(sandbox.client.readAccount()).rejects.toMatchObject({ status: 500 });
});

test("a key without the prefix of its environment is tried on live and then on sandbox", async () => {
  const api = new PaddleApiFake();
  const sandboxKey = api.key("sandbox").replace("pdl_sdbx_apikey_", "legacy_");
  api.keys.set(sandboxKey, {
    environment: "sandbox",
    accountName: "Legacy",
    permissions: ["transaction.write", "subscription.write", "customer.read", "adjustment.read"],
  });
  expect(await paddleClient(sandboxKey, api.outbound).readAccount()).toEqual({
    label: "Legacy",
    environment: "sandbox",
  });
  expect(api.requests.map((request) => request.url.origin)).toEqual([
    "https://api.paddle.com",
    "https://sandbox-api.paddle.com",
  ]);
});

test("the webhook is registered with the events the adapter applies and deleted once", async () => {
  const { api, client } = world();
  const created = await client.createWebhook("https://licenses.example.com/v1/providers/ppv_1/webhook");
  expect(created?.secret).toStartWith("pdl_ntfset_");
  const [request] = api.requests;
  expect(request?.method).toBe("POST");
  expect(request?.body).toEqual({
    description: "Marquekey licenses",
    type: "url",
    destination: "https://licenses.example.com/v1/providers/ppv_1/webhook",
    api_version: 1,
    include_sensitive_fields: false,
    traffic_source: "platform",
    subscribed_events: [...PADDLE_EVENTS],
  });
  await client.deleteWebhook(created?.id ?? "");
  await client.deleteWebhook(created?.id ?? "");
  expect(api.tables["notification-settings"]?.size).toBe(0);
});

test("the customer portal links to the subscription, a dispute cancels at the end of the period and the catalog lists prices", async () => {
  const { api, client } = world();
  const price = api.price({ name: "Yearly", amount: 30_000, cycle: { interval: "year", frequency: 1 } }, AT);
  api.price({ name: "Weekly", amount: 100, cycle: { interval: "week", frequency: 1 } }, AT);
  const purchase = api.checkout({ price, email: "ada@example.com", at: AT });
  const url = await client.customerPortalUrl({
    customerId: purchase.subscription.customer_id as string,
    subscriptionId: purchase.subscriptionId as string,
  });
  expect(url).toContain(`action=view_subscription&subscription_id=${purchase.subscriptionId}`);
  expect(api.portalSessions).toEqual([
    { customerId: purchase.subscription.customer_id as string, body: { subscription_ids: [purchase.subscriptionId] } },
  ]);
  await client.cancelSubscription(purchase.subscriptionId as string);
  expect(api.canceled).toEqual([
    { id: purchase.subscriptionId as string, body: { effective_from: "next_billing_period" } },
  ]);
  const catalog = await client.listCatalog();
  expect(catalog).toContainEqual({
    ref: price.id as string,
    name: expect.stringContaining("Yearly"),
    interval: "P1Y",
    amount: 30_000,
    currency: "USD",
  });
  expect(catalog.find((item) => item.name.includes("Weekly"))?.interval).toBeNull();
});
