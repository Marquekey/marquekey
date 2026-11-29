import { afterAll, beforeAll, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { webhookEnvelopeSchema } from "@marquekey/contracts/webhook";
import { apiKeys } from "@marquekey/db/api-keys";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeWebhook, makeWebhookDelivery } from "@marquekey/db/testing/webhooks.factory";
import { webhookDeliveries, webhooks } from "@marquekey/db/webhooks";
import { newId } from "@marquekey/platform/ids";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addDays, addSeconds } from "@marquekey/platform/time";
import { and, eq, inArray } from "drizzle-orm";
import { purgeExpiredEvents } from "../events/events.service.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { createTestCa } from "../infra/outbound-http.test-ca.ts";
import { createOutboundHttp, isPrivateAddress, isPublicAddress } from "../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { signatureOf, sweepWebhooks } from "./webhooks.deliver.ts";
import { clearExpiredPreviousSecrets, purgeWebhookDeliveries } from "./webhooks.retention.ts";

const random = seededRandom("webhooks");
const harness = useHarness("webhooks");
const PUBLIC_IP = "93.184.216.34";
const HOST = "hooks.example.test";

interface Received {
  headers: IncomingMessage["headers"];
  body: string;
}

const ca = await createTestCa();
const material = await ca.issue(HOST);
const received: Received[] = [];
let status = 200;
let delayMs = 0;
const server = createHttpsServer(material, (request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    received.push({ headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
    response.statusCode = status;
    setTimeout(() => response.end("ok"), delayMs);
  });
});
const plain = createServer((_request, response) => response.end("plain"));
let port = 0;

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
  plain.close();
});

function fakeDeps(resolve: (host: string) => string[] = () => [PUBLIC_IP]) {
  const resolved: string[] = [];
  const connected: string[] = [];
  const outbound = createOutboundHttp({
    resolve: async (host) => {
      resolved.push(host);
      return resolve(host);
    },
    isAllowed: (address, allowPrivate) => isPublicAddress(address) || (allowPrivate && isPrivateAddress(address)),
    connectTo: (address) => {
      connected.push(address);
      return { host: "127.0.0.1", port };
    },
    plainHttpAllowlist: new Set(),
    ca: ca.certificate,
    limits: async () => ({ timeoutMs: 3000, maxBytes: 4096, maxRedirects: 0 }),
  });
  const deps: Deps = { ...harness.deps, outbound };
  return { deps, resolved, connected, routes: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
}

let counter = 0;
function tenant() {
  const vendorId = fixtureId(random, "ven_");
  const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "test",
    resellerId: null,
    ...extra,
  });
  return { vendorId, owner };
}

async function newProduct(owner: TestPrincipal) {
  const created = await harness.request(owner, "POST", "/v1/products", {
    slug: `hooks-${counter++}`,
    name: "Hooks product",
  });
  expect(created.status).toBe(201);
  return (created.json as { id: string }).id;
}

function contextOf(vendorId: string, productId: string, mode: "test" | "live" = "test"): FixtureContext {
  return createFixtureContext(harness.sql, { seed: `webhooks:${counter++}`, tenant: { vendorId, productId, mode } });
}

interface Created {
  webhook: { id: string; productIds: string[] | null; mode: string; url: string };
  signingSecret: string;
}

async function createHook(
  client: { request: typeof harness.request },
  principal: TestPrincipal,
  extra: Record<string, unknown> = {},
) {
  const response = await client.request(principal, "POST", "/v1/webhooks", {
    url: `https://${HOST}/hook`,
    events: ["license.created"],
    ...extra,
  });
  return { response, body: response.json as Created };
}

async function resetDeliveryClock(webhookId: string) {
  await harness.db
    .update(webhookDeliveries)
    .set({ retryWindowAt: FIXED_NOW })
    .where(eq(webhookDeliveries.webhookId, webhookId));
}

async function deliveriesOf(webhookId: string) {
  return harness.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhookId));
}

test("a webhook is created with a signing secret shown once, sealed in the database and never listed", async () => {
  const { owner } = tenant();
  const { routes } = fakeDeps();
  const { response, body } = await createHook(routes, owner());
  expect(response.status).toBe(201);
  expect(body.signingSecret.startsWith("mk_whsec_")).toBe(true);
  const [row] = await harness.db.select().from(webhooks).where(eq(webhooks.id, body.webhook.id));
  expect(row?.secretEnc.startsWith("v2.")).toBe(true);
  expect(row?.secretEnc).not.toContain(body.signingSecret);
  const listed = await routes.request(owner(), "GET", "/v1/webhooks");
  const got = await routes.request(owner(), "GET", `/v1/webhooks/${body.webhook.id}`);
  for (const text of [listed.text, got.text]) {
    expect(text).not.toContain(body.signingSecret);
    expect(text).not.toContain("secretEnc");
  }
  expect((listed.json as { data: unknown[] }).data).toHaveLength(1);
  const audit = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, owner().vendorId), eq(events.action, "webhook.created")));
  expect(audit).toHaveLength(1);
  expect(JSON.stringify(audit)).not.toContain(HOST);
});

test("an event is delivered only to the webhooks of its mode and product", async () => {
  const { vendorId, owner } = tenant();
  const productA = await newProduct(owner());
  const productB = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const all = (await createHook(routes, owner())).body;
  const onlyA = (await createHook(routes, owner(), { productIds: [productA] })).body;
  const onlyB = (await createHook(routes, owner(), { productIds: [productB] })).body;
  const live = (await createHook(routes, owner({ mode: "live" }))).body;
  const unrelated = (await createHook(routes, owner(), { events: ["license.revoked"] })).body;
  const ctx = contextOf(vendorId, productA);
  await makeEvent(ctx);
  const counts = async () => ({
    all: (await deliveriesOf(all.webhook.id)).length,
    onlyA: (await deliveriesOf(onlyA.webhook.id)).length,
    onlyB: (await deliveriesOf(onlyB.webhook.id)).length,
    live: (await deliveriesOf(live.webhook.id)).length,
    unrelated: (await deliveriesOf(unrelated.webhook.id)).length,
  });
  expect(await counts()).toEqual({ all: 1, onlyA: 1, onlyB: 0, live: 0, unrelated: 0 });
  await makeEvent(contextOf(vendorId, productA, "live"));
  expect(await counts()).toEqual({ all: 1, onlyA: 1, onlyB: 0, live: 1, unrelated: 0 });
  expect(deps).toBeDefined();
});

test("a delivery carries the Marquekey headers, a valid envelope and a signature of the secret", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body: hook } = await createHook(routes, owner());
  const event = await makeEvent(contextOf(vendorId, productId), { data: { seats: 3 } });
  received.length = 0;
  expect(await sweepWebhooks(deps)).toBeGreaterThanOrEqual(1);
  const [delivery] = await deliveriesOf(hook.webhook.id);
  expect(delivery).toMatchObject({ status: "delivered", attempts: 1, lastResponseCode: 200, lastError: null });
  const hit = received.find((item) => item.headers["marquekey-delivery"] === delivery?.id);
  expect(hit).toBeDefined();
  const envelope = webhookEnvelopeSchema.parse(JSON.parse(hit?.body ?? ""));
  expect(envelope).toMatchObject({
    id: event.id,
    type: "license.created",
    mode: "test",
    productId,
    data: { seats: 3 },
  });
  expect(hit?.headers["marquekey-event"]).toBe("license.created");
  const signature = String(hit?.headers["marquekey-signature"]);
  const [stamp, v1, ...rest] = signature.split(",");
  expect(rest).toEqual([]);
  expect(v1).toBe(`v1=${signatureOf(hook.signingSecret, Number(stamp?.slice(2)), hit?.body ?? "")}`);
  expect(Number(stamp?.slice(2))).toBe(Math.floor(FIXED_NOW.getTime() / 1000));
});

test("rotating the secret signs with both secrets for the overlap and then only with the new one", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body: hook } = await createHook(routes, owner());
  const rotated = await routes.request(owner(), "POST", `/v1/webhooks/${hook.webhook.id}/rotate-secret`);
  expect(rotated.status).toBe(200);
  const next = (rotated.json as Created).signingSecret;
  expect(next).not.toBe(hook.signingSecret);
  expect((rotated.json as { webhook: { dualSigningUntil: string } }).webhook.dualSigningUntil).toBe(
    addDays(FIXED_NOW, 1).toISOString(),
  );
  received.length = 0;
  await makeEvent(contextOf(vendorId, productId));
  await sweepWebhooks(deps);
  const first = received.at(-1);
  const stamp = Number(String(first?.headers["marquekey-signature"]).split(",")[0]?.slice(2));
  expect(String(first?.headers["marquekey-signature"]).split(",").slice(1)).toEqual([
    `v1=${signatureOf(next, stamp, first?.body ?? "")}`,
    `v1=${signatureOf(hook.signingSecret, stamp, first?.body ?? "")}`,
  ]);
  harness.clock.advance(25 * 3600 * 1000);
  received.length = 0;
  await makeEvent(contextOf(vendorId, productId), { at: harness.clock.now() });
  await sweepWebhooks(deps);
  expect(String(received.at(-1)?.headers["marquekey-signature"]).split(",")).toHaveLength(2);
  const overlap = await routes.request(owner(), "GET", `/v1/webhooks/${hook.webhook.id}`);
  expect((overlap.json as { dualSigningUntil: string | null }).dualSigningUntil).toBeNull();
  await clearExpiredPreviousSecrets(deps);
  const [row] = await harness.db.select().from(webhooks).where(eq(webhooks.id, hook.webhook.id));
  expect(row?.previousSecretEnc).toBeNull();
});

test("failures retry with an exponential backoff from the settings and give up at the end of the window", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  await harness.db.insert(instanceSettings).values([
    { key: "webhooks.backoffBaseSeconds", value: 20 },
    { key: "webhooks.backoffMaxSeconds", value: 60 },
  ]);
  await harness.db.insert(vendorSettings).values({ vendorId, key: "webhooks.retryWindowSeconds", value: 3600 });
  const { routes, deps } = fakeDeps();
  const { body: hook } = await createHook(routes, owner(), { events: ["license.suspended"] });
  await makeEvent(contextOf(vendorId, productId), { action: "license.suspended" });
  await resetDeliveryClock(hook.webhook.id);
  status = 500;
  try {
    const waits: number[] = [];
    for (let round = 1; round <= 3; round += 1) {
      await sweepWebhooks(deps);
      const [delivery] = await deliveriesOf(hook.webhook.id);
      expect(delivery).toMatchObject({
        status: "failed",
        attempts: round,
        lastResponseCode: 500,
        lastError: "http_status",
      });
      waits.push((delivery?.nextAttemptAt?.getTime() ?? 0) - harness.clock.now().getTime());
      const before = received.length;
      await sweepWebhooks(deps);
      expect(received.length).toBe(before);
      harness.clock.advance(waits.at(-1) ?? 0);
    }
    expect(waits).toEqual([20_000, 40_000, 60_000]);
    harness.clock.advance(3600 * 1000);
    await sweepWebhooks(deps);
    const [dead] = await deliveriesOf(hook.webhook.id);
    expect(dead).toMatchObject({ status: "dead", attempts: 4, nextAttemptAt: null });
    const notices = await harness.db
      .select()
      .from(notificationEvents)
      .where(and(eq(notificationEvents.vendorId, vendorId), eq(notificationEvents.type, "webhook.delivery_failed")));
    expect(notices).toHaveLength(1);
    expect(notices[0]?.subjectRef).toBe(hook.webhook.id);
    expect(JSON.stringify(notices[0]?.data)).not.toContain("/hook");
    expect(await sweepWebhooks(deps)).toBe(0);
    status = 200;
    const retried = await routes.request(owner(), "POST", `/v1/webhook-deliveries/${dead?.id}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.json).toMatchObject({ status: "pending", attempts: 0, eventAction: "license.suspended" });
    const again = await routes.request(owner(), "POST", `/v1/webhook-deliveries/${dead?.id}/retry`);
    expect(again.status).toBe(409);
    await sweepWebhooks(deps);
    expect((await deliveriesOf(hook.webhook.id))[0]?.status).toBe("delivered");
  } finally {
    status = 200;
  }
});

test("a hostname that is public when the webhook is checked and private when it is delivered is never reached", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  let answers = [[PUBLIC_IP], ["10.0.0.5"]];
  const fake = fakeDeps(() => answers.shift() ?? ["10.0.0.5"]);
  const { body: hook } = await createHook(fake.routes, owner());
  expect(fake.resolved).toHaveLength(1);
  await makeEvent(contextOf(vendorId, productId));
  received.length = 0;
  await sweepWebhooks(fake.deps);
  const [delivery] = await deliveriesOf(hook.webhook.id);
  expect(delivery?.status).toBe("failed");
  expect(delivery?.lastError).toBe("address_not_allowed");
  expect(fake.connected).toEqual([]);
  expect(received).toHaveLength(0);
  expect(fake.resolved).toHaveLength(2);
  answers = [];
});

test("a delivery resolves its host once and connects to the very address it checked", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const sequence = [[PUBLIC_IP], ["8.8.8.8"], ["10.0.0.5"]];
  const fake = fakeDeps(() => sequence.shift() ?? ["10.0.0.5"]);
  const { body: hook } = await createHook(fake.routes, owner());
  await makeEvent(contextOf(vendorId, productId));
  await sweepWebhooks(fake.deps);
  expect((await deliveriesOf(hook.webhook.id))[0]?.status).toBe("delivered");
  expect(fake.resolved).toHaveLength(2);
  expect(fake.connected).toEqual(["8.8.8.8"]);
});

test("private, loopback and credentialed URLs are refused, plain http and redirects are not followed", async () => {
  const { owner } = tenant();
  const { routes } = fakeDeps((host) => (host === "internal.test" ? ["10.0.0.9"] : [PUBLIC_IP]));
  for (const url of [
    "https://127.0.0.1/hook",
    "https://[::1]/hook",
    "https://169.254.169.254/latest",
    "https://10.1.2.3/hook",
    "https://internal.test/hook",
    "http://hooks.example.test/hook",
    "https://user:pass@hooks.example.test/hook",
    "https://hooks.example.test/hook#frag",
    "not a url",
  ]) {
    const refused = await routes.request(owner(), "POST", "/v1/webhooks", { url, events: ["license.created"] });
    expect(refused.status, url).toBe(422);
    expect((refused.json as { code: string }).code).toBe("webhook_url_invalid");
  }
  expect((await routes.request(owner(), "GET", "/v1/webhooks")).json).toMatchObject({ data: [] });
});

test("the operator may allow private targets, and then plain http to a private address works", async () => {
  const { owner } = tenant();
  await harness.db.insert(instanceSettings).values({ key: "webhooks.allowPrivateTargets", value: true });
  try {
    const { routes } = fakeDeps((host) => (host === "internal.test" ? ["10.0.0.9"] : [PUBLIC_IP]));
    const created = await routes.request(owner(), "POST", "/v1/webhooks", {
      url: "http://internal.test/hook",
      events: ["license.created"],
    });
    expect(created.status).toBe(201);
    const loop = await routes.request(owner(), "POST", "/v1/webhooks", {
      url: "https://127.0.0.1/hook",
      events: ["license.created"],
    });
    expect(loop.status).toBe(422);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "webhooks.allowPrivateTargets"));
  }
});

test("a redirect is a failed delivery and its target is never requested", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const redirecting = createHttpsServer(material, (_request, response) => {
    response.statusCode = 302;
    response.setHeader("location", "https://127.0.0.1/steal");
    response.end();
  });
  redirecting.listen(0, "127.0.0.1");
  await once(redirecting, "listening");
  const address = redirecting.address();
  const original = port;
  port = typeof address === "object" && address ? address.port : 0;
  try {
    const fake = fakeDeps();
    const { body: hook } = await createHook(fake.routes, owner());
    await makeEvent(contextOf(vendorId, productId));
    await sweepWebhooks(fake.deps);
    expect((await deliveriesOf(hook.webhook.id))[0]).toMatchObject({ status: "failed", lastResponseCode: 302 });
    expect(fake.connected).toEqual([PUBLIC_IP]);
  } finally {
    port = original;
    redirecting.closeAllConnections();
    redirecting.close();
  }
});

test("a disabled webhook, a deleted one and a webhook of another mode stop receiving deliveries", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body: hook } = await createHook(routes, owner());
  await makeEvent(contextOf(vendorId, productId));
  expect((await routes.request(owner(), "PATCH", `/v1/webhooks/${hook.webhook.id}`, { active: false })).status).toBe(
    200,
  );
  await sweepWebhooks(deps);
  expect((await deliveriesOf(hook.webhook.id))[0]).toMatchObject({
    status: "dead",
    lastError: "webhook_disabled",
  });
  await makeEvent(contextOf(vendorId, productId));
  expect(await deliveriesOf(hook.webhook.id)).toHaveLength(1);
  expect((await routes.request(owner({ mode: "live" }), "GET", `/v1/webhooks/${hook.webhook.id}`)).status).toBe(404);
  expect((await routes.request(owner(), "DELETE", `/v1/webhooks/${hook.webhook.id}`)).status).toBe(200);
  expect(await deliveriesOf(hook.webhook.id)).toHaveLength(0);
  expect((await routes.request(owner(), "GET", `/v1/webhooks/${hook.webhook.id}`)).status).toBe(404);
});

test("the limit of webhooks per mode holds and products of other vendors are refused", async () => {
  const { vendorId, owner } = tenant();
  const { vendorId: otherVendor, owner: other } = tenant();
  const foreignProduct = await newProduct(other());
  await newProduct(owner());
  await harness.db.insert(vendorSettings).values({ vendorId, key: "webhooks.maxPerMode", value: 2 });
  const { routes } = fakeDeps();
  expect((await createHook(routes, owner())).response.status).toBe(201);
  expect((await createHook(routes, owner(), { productIds: [foreignProduct] })).response.status).toBe(404);
  expect((await createHook(routes, owner())).response.status).toBe(201);
  const third = await createHook(routes, owner());
  expect(third.response.status).toBe(409);
  expect((third.response.json as { code: string }).code).toBe("webhook_limit_reached");
  expect((await createHook(routes, owner({ mode: "live" }))).response.status).toBe(201);
  expect(otherVendor).not.toBe(vendorId);
});

test("an API key restricted to products only sees and manages webhooks inside them", async () => {
  const { vendorId, owner } = tenant();
  const productA = await newProduct(owner());
  const productB = await newProduct(owner());
  const { routes } = fakeDeps();
  const wide = (await createHook(routes, owner())).body;
  const narrow = (await createHook(routes, owner(), { productIds: [productA] })).body;
  const elsewhere = (await createHook(routes, owner(), { productIds: [productB] })).body;
  const user = await harness.createUser({ vendorId, role: "owner" });
  const secret = generateSecret("mk_sk_test_");
  await harness.db.insert(apiKeys).values({
    id: newId("key_", FIXED_NOW),
    vendorId,
    mode: "test",
    productIds: [productA],
    name: "scoped",
    keyHash: hashSecret(secret),
    keyPrefix: secret.slice(0, 15),
    scopes: ["webhooks:read", "webhooks:write"],
    createdBy: user.userId,
    createdAt: FIXED_NOW,
  });
  const headers = { authorization: `Bearer ${secret}` };
  const asKey = (method: string, path: string, body?: unknown) => routes.request(null, method, path, body, { headers });
  const seen = (await asKey("GET", "/v1/webhooks")).json as { data: { id: string }[] };
  expect(seen.data.map((hook) => hook.id)).toEqual([narrow.webhook.id]);
  for (const hook of [wide, elsewhere]) {
    expect((await asKey("GET", `/v1/webhooks/${hook.webhook.id}`)).status).toBe(404);
    expect((await asKey("DELETE", `/v1/webhooks/${hook.webhook.id}`)).status).toBe(404);
  }
  const body = { url: `https://${HOST}/hook`, events: ["license.created"] };
  expect((await asKey("POST", "/v1/webhooks", { ...body, productIds: [productB] })).status).toBe(404);
  const defaulted = await asKey("POST", "/v1/webhooks", body);
  expect((defaulted.json as Created).webhook.productIds).toEqual([productA]);
  expect(vendorId).toBeDefined();
});

test("the retention job removes old finished deliveries and keeps recent and pending ones", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const ctx = contextOf(vendorId, productId);
  const hook = await makeWebhook(ctx);
  const event = await makeEvent(ctx, { action: "license.revoked" });
  const old = addDays(FIXED_NOW, -40);
  const rows = {
    oldDelivered: await makeWebhookDelivery(ctx, {
      webhook: hook,
      event,
      status: "delivered",
      deliveredAt: old,
      createdAt: old,
    }),
    oldDead: await makeWebhookDelivery(ctx, {
      webhook: hook,
      event,
      status: "dead",
      createdAt: old,
    }),
    oldPending: await makeWebhookDelivery(ctx, {
      webhook: hook,
      event,
      createdAt: old,
    }),
    recent: await makeWebhookDelivery(ctx, {
      webhook: hook,
      event,
      status: "dead",
      createdAt: addDays(FIXED_NOW, -2),
    }),
  };
  expect(await purgeWebhookDeliveries(harness.deps)).toBeGreaterThanOrEqual(2);
  const left = (await deliveriesOf(hook.id)).map((row) => row.id).sort();
  expect(left).toEqual([rows.oldPending.id, rows.recent.id].sort());
});

test("the event retention job removes events past the retention of each vendor only", async () => {
  const { vendorId, owner } = tenant();
  const { vendorId: kept, owner: keeper } = tenant();
  const productId = await newProduct(owner());
  const keptProduct = await newProduct(keeper());
  await harness.db.insert(vendorSettings).values({ vendorId: kept, key: "events.retentionDays", value: 730 });
  const stale = addDays(FIXED_NOW, -400);
  const old = await makeEvent(contextOf(vendorId, productId), { at: stale });
  const fresh = await makeEvent(contextOf(vendorId, productId), { at: addDays(FIXED_NOW, -10) });
  const longKept = await makeEvent(contextOf(kept, keptProduct), { at: stale });
  await harness.db.insert(instanceSettings).values({ key: "events.purgeBatchSize", value: 100 }).onConflictDoNothing();
  expect(await purgeExpiredEvents(harness.deps)).toBeGreaterThanOrEqual(1);
  const present = async (id: string) => (await harness.db.select().from(events).where(eq(events.id, id))).length;
  expect(await present(old.id)).toBe(0);
  expect(await present(fresh.id)).toBe(1);
  expect(await present(longKept.id)).toBe(1);
  await expect((async () => harness.db.delete(events).where(eq(events.id, fresh.id)))()).rejects.toThrow();
});

test("a worker that dies mid-delivery leaves a lock that expires and the delivery is claimed again", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body: hook } = await createHook(routes, owner());
  await makeEvent(contextOf(vendorId, productId));
  await harness.db
    .update(webhookDeliveries)
    .set({ lockedUntil: addSeconds(FIXED_NOW, 60), attempts: 1 })
    .where(eq(webhookDeliveries.webhookId, hook.webhook.id));
  await sweepWebhooks(deps);
  expect((await deliveriesOf(hook.webhook.id))[0]).toMatchObject({ status: "pending", attempts: 1 });
  harness.clock.advance(61_000);
  await sweepWebhooks(deps);
  expect((await deliveriesOf(hook.webhook.id))[0]).toMatchObject({ status: "delivered", attempts: 2 });
});

test("a delivery stays claimed for its timeout plus the margin, so a slow one is never claimed twice", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  await harness.db.insert(instanceSettings).values([
    { key: "webhooks.timeoutSeconds", value: 50 },
    { key: "webhooks.lockSeconds", value: 10 },
  ]);
  try {
    const { routes, deps } = fakeDeps();
    const { body: hook } = await createHook(routes, owner());
    await makeEvent(contextOf(vendorId, productId));
    delayMs = 800;
    received.length = 0;
    const slow = sweepWebhooks(deps);
    await new Promise((resolve) => setTimeout(resolve, 200));
    harness.clock.advance(55_000);
    await sweepWebhooks(deps);
    await slow;
    expect(received.filter((item) => item.headers["marquekey-event"] === "license.created")).toHaveLength(1);
    expect((await deliveriesOf(hook.webhook.id))[0]).toMatchObject({ status: "delivered", attempts: 1 });
  } finally {
    delayMs = 0;
    await harness.db
      .delete(instanceSettings)
      .where(inArray(instanceSettings.key, ["webhooks.timeoutSeconds", "webhooks.lockSeconds"]));
  }
});

test("retrying a delivery wakes the sweepers through the webhooks channel", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const { routes } = fakeDeps();
  const { body: hook } = await createHook(routes, owner());
  const event = await makeEvent(contextOf(vendorId, productId));
  const dead = await makeWebhookDelivery(contextOf(vendorId, productId), {
    webhook: hook.webhook,
    event,
    status: "dead",
  });
  const heard: string[] = [];
  const subscription = await harness.sql.listen("webhooks", () => heard.push("kick"));
  try {
    expect((await routes.request(owner(), "POST", `/v1/webhook-deliveries/${dead.id}/retry`)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(heard.length).toBeGreaterThanOrEqual(1);
  } finally {
    await subscription.unlisten();
  }
});

test("a vendor with a slow endpoint does not delay the deliveries of another vendor", async () => {
  const slow = tenant();
  const fast = tenant();
  const slowProduct = await newProduct(slow.owner());
  const fastProduct = await newProduct(fast.owner());
  const { routes, deps } = fakeDeps();
  await createHook(routes, slow.owner(), { url: "https://slow.example.test/hook" });
  const { body: fastHook } = await createHook(routes, fast.owner());
  for (let index = 0; index < 30; index++) {
    await makeEvent(contextOf(slow.vendorId, slowProduct));
  }
  await makeEvent(contextOf(fast.vendorId, fastProduct));
  const [fastDelivery] = await deliveriesOf(fastHook.webhook.id);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached = () => {};
  const fastReached = new Promise<string>((resolve) => {
    reached = () => resolve("fast");
  });
  let slowInFlight = 0;
  let slowPeak = 0;
  const blocking: Deps = {
    ...deps,
    outbound: {
      ...deps.outbound,
      fetch: async (input, init) => {
        if (new URL(input).host === "slow.example.test") {
          slowInFlight += 1;
          slowPeak = Math.max(slowPeak, slowInFlight);
          await gate;
          slowInFlight -= 1;
        }
        if (new Headers(init?.headers).get("marquekey-delivery") === fastDelivery?.id) {
          reached();
        }
        return new Response("ok", { status: 200 });
      },
    },
  };
  const sweep = sweepWebhooks(blocking);
  const timeout = new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 3000));
  const first = await Promise.race([fastReached, timeout]);
  release();
  expect(await sweep).toBeGreaterThanOrEqual(31);
  expect(first).toBe("fast");
  expect(slowPeak).toBeLessThanOrEqual(5);
  expect((await deliveriesOf(fastHook.webhook.id))[0]?.status).toBe("delivered");
});
