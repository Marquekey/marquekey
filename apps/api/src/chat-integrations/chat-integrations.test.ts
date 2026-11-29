import { afterAll, beforeAll, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer as createHttpsServer } from "node:https";
import { chatIntegrations, chatMessages } from "@marquekey/db/chat-integrations";
import { events } from "@marquekey/db/events";
import { notificationDeliveries, notificationEvents } from "@marquekey/db/notifications";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { webhookDeliveries } from "@marquekey/db/webhooks";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { createTestCa } from "../infra/outbound-http.test-ca.ts";
import { createOutboundHttp, isPrivateAddress, isPublicAddress } from "../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { publicShop } from "../links/testing/links.fixtures.ts";
import { fanOutPendingEvents } from "../notification-deliveries/notification-deliveries.fanout.ts";
import { emit, vendorWith } from "../notifications/test/notifications.lab.ts";
import { sweepChatMessages } from "./chat-integrations.deliver.ts";
import { purgeChatMessages } from "./chat-integrations.retention.ts";

const random = seededRandom("chat-integrations");
const harness = useHarness("chat");
const PUBLIC_IP = "93.184.216.34";
const TEAMS_HOST = "acme.webhook.office.com";
const SLACK_URL = "https://hooks.slack.com/services/T000/B000/SECRETSLACKTOKEN";
const DISCORD_URL = "https://discord.com/api/webhooks/123/SECRETDISCORDTOKEN";
const TEAMS_URL = `https://${TEAMS_HOST}/webhookb2/abc/SECRETTEAMSTOKEN`;

const ca = await createTestCa();
const material = await ca.issue("hooks.slack.com", { names: ["hooks.slack.com", "discord.com", TEAMS_HOST] });
const received: { url: string; host: string; body: string }[] = [];
let status = 200;
let retryAfter: string | null = null;
const server = createHttpsServer(material, (request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    received.push({
      url: request.url ?? "",
      host: request.headers.host ?? "",
      body: Buffer.concat(chunks).toString("utf8"),
    });
    response.statusCode = status;
    if (retryAfter) {
      response.setHeader("retry-after", retryAfter);
    }
    response.end("ok");
  });
});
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
});

function fakeDeps(resolved = PUBLIC_IP) {
  const outbound = createOutboundHttp({
    resolve: async () => [resolved],
    isAllowed: (address, allowPrivate) => isPublicAddress(address) || (allowPrivate && isPrivateAddress(address)),
    connectTo: () => ({ host: "127.0.0.1", port }),
    plainHttpAllowlist: new Set(),
    ca: ca.certificate,
    limits: async () => ({ timeoutMs: 3000, maxBytes: 4096, maxRedirects: 0 }),
  });
  const deps: Deps = { ...harness.deps, outbound };
  return { deps, routes: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
}

function tenant() {
  const vendorId = fixtureId(random, "ven_");
  const principal = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "test",
    resellerId: null,
    ...extra,
  });
  return { vendorId, principal };
}

interface Created {
  id: string;
  provider: string;
  name: string;
  urlHost: string;
  eventTypes: string[];
  errorCode: string | null;
}

let names = 0;
async function connect(
  routes: ReturnType<typeof fakeDeps>["routes"],
  principal: TestPrincipal,
  extra: Record<string, unknown> = {},
) {
  const response = await routes.request(principal, "POST", "/v1/chat-integrations", {
    provider: "slack",
    name: `Channel ${names++}`,
    url: SLACK_URL,
    eventTypes: ["order.mismatch"],
    ...extra,
  });
  return { response, body: response.json as Created };
}

const messagesOf = (integrationId: string) =>
  harness.db.select().from(chatMessages).where(eq(chatMessages.chatIntegrationId, integrationId));

async function reset() {
  status = 200;
  await sweepChatMessages(fakeDeps().deps);
  received.length = 0;
  status = 200;
  retryAfter = null;
}

test("an address is sealed, shown never again and the audit trail does not carry it", async () => {
  await reset();
  const { vendorId, principal } = tenant();
  const { routes } = fakeDeps();
  const { response, body } = await connect(routes, principal());
  expect(response.status).toBe(201);
  expect(body.urlHost).toBe("hooks.slack.com");
  const [row] = await harness.db.select().from(chatIntegrations).where(eq(chatIntegrations.id, body.id));
  expect(row?.urlEnc.startsWith("v2.")).toBe(true);
  expect(row?.urlEnc).not.toContain("SECRETSLACKTOKEN");
  const listed = await routes.request(principal(), "GET", "/v1/chat-integrations");
  const got = await routes.request(principal(), "GET", `/v1/chat-integrations/${body.id}`);
  for (const text of [response.text, listed.text, got.text]) {
    expect(text).not.toContain("SECRETSLACKTOKEN");
    expect(text).not.toContain("urlEnc");
  }
  const audit = await harness.db.select().from(events).where(eq(events.vendorId, vendorId));
  expect(JSON.stringify(audit)).not.toContain("SECRETSLACKTOKEN");
});

test("an address must belong to the provider, use https and carry no credentials", async () => {
  const { principal } = tenant();
  const { routes } = fakeDeps();
  for (const [provider, url] of [
    ["slack", "https://evil.example.test/services/T/B/x"],
    ["slack", "http://hooks.slack.com/services/T/B/x"],
    ["slack", "https://user:pass@hooks.slack.com/services/T/B/x"],
    ["slack", "https://hooks.slack.com/other"],
    ["discord", SLACK_URL],
    ["teams", "https://hooks.slack.com/services/T/B/x"],
    ["teams", "https://169.254.169.254/latest"],
  ] as const) {
    const { response } = await connect(routes, principal(), { provider, url });
    expect(response.status).toBe(422);
    expect(response.json).toMatchObject({ code: "chat_url_invalid" });
  }
  expect((await connect(routes, principal(), { provider: "discord", url: DISCORD_URL })).response.status).toBe(201);
  expect((await connect(routes, principal(), { provider: "teams", url: TEAMS_URL })).response.status).toBe(201);
});

test("names are unique per mode, event types must exist and the mode has a limit", async () => {
  const { vendorId, principal } = tenant();
  const { routes } = fakeDeps();
  expect((await connect(routes, principal(), { name: "Same" })).response.status).toBe(201);
  const taken = await connect(routes, principal(), { name: "Same" });
  expect(taken.response.status).toBe(409);
  expect(taken.response.json).toMatchObject({ code: "chat_name_taken" });
  expect((await connect(routes, principal({ mode: "live" }), { name: "Same" })).response.status).toBe(201);
  expect((await connect(routes, principal(), { eventTypes: ["nope.nothing"] })).response.status).toBe(400);
  expect((await connect(routes, principal(), { eventTypes: ["backup.failed"] })).response.status).toBe(400);
  await harness.sql`insert into vendor_settings (vendor_id, key, value) values (${vendorId}, 'chat.maxPerMode', '1'::jsonb)
    on conflict (vendor_id, key) do update set value = excluded.value`;
  const over = await connect(routes, principal());
  expect(over.response.status).toBe(409);
  expect(over.response.json).toMatchObject({ code: "chat_limit_reached" });
});

test("a role subscribes a channel only to the notices it receives and keeps the ones an owner chose", async () => {
  const { principal } = tenant();
  const { routes } = fakeDeps();
  const admin = principal({ role: "admin" });
  const refused = await connect(routes, admin, { eventTypes: ["order.mismatch", "user.second_factor_disabled"] });
  expect(refused.response.status).toBe(403);
  expect(refused.response.json).toMatchObject({ code: "forbidden", setting: "eventTypes" });
  const own = await connect(routes, admin);
  expect(own.response.status).toBe(201);
  const added = await routes.request(admin, "PATCH", `/v1/chat-integrations/${own.body.id}`, {
    eventTypes: ["order.mismatch", "break_glass.opened"],
  });
  expect(added.status).toBe(403);
  const chosen = await connect(routes, principal({ role: "owner" }), {
    eventTypes: ["order.mismatch", "user.second_factor_disabled"],
  });
  expect(chosen.response.status).toBe(201);
  const renamed = await routes.request(admin, "PATCH", `/v1/chat-integrations/${chosen.body.id}`, {
    name: `Renamed ${names++}`,
    eventTypes: ["user.second_factor_disabled"],
  });
  expect(renamed.status).toBe(200);
  expect((renamed.json as Created).eventTypes).toEqual(["user.second_factor_disabled"]);
});

test("a new address must suit every notice of the channel for the role that sets it", async () => {
  const { vendorId, principal } = tenant();
  const { routes } = fakeDeps();
  const admin = principal({ role: "admin" });
  const owner = principal({ role: "owner" });
  const chosen = await connect(routes, owner, {
    eventTypes: ["order.mismatch", "user.second_factor_disabled", "break_glass.opened"],
  });
  expect(chosen.response.status).toBe(201);
  const path = `/v1/chat-integrations/${chosen.body.id}`;
  const sealedUrl = async () =>
    (await harness.db.select().from(chatIntegrations).where(eq(chatIntegrations.id, chosen.body.id)))[0]?.urlEnc;
  const before = await sealedUrl();
  const redirected = await routes.request(admin, "PATCH", path, { url: `${SLACK_URL}2` });
  expect(redirected.status).toBe(403);
  expect(redirected.json).toMatchObject({ code: "forbidden", setting: "eventTypes" });
  expect(JSON.stringify(redirected.json)).toContain("user.second_factor_disabled");
  expect(JSON.stringify(redirected.json)).toContain("break_glass.opened");
  expect(await sealedUrl()).toBe(before);
  const withTypes = await routes.request(admin, "PATCH", path, {
    url: `${SLACK_URL}2`,
    eventTypes: ["user.second_factor_disabled"],
  });
  expect(withTypes.status).toBe(403);
  const disabled = await routes.request(admin, "PATCH", path, { isEnabled: false });
  expect(disabled.status).toBe(200);
  expect((disabled.json as Created).eventTypes).toEqual(chosen.body.eventTypes);
  const moved = await routes.request(owner, "PATCH", path, { url: `${SLACK_URL}2` });
  expect(moved.status).toBe(200);
  expect((moved.json as Created).eventTypes).toEqual(chosen.body.eventTypes);
  const audit = await harness.db
    .select({ data: events.data })
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "chat_integration.updated")));
  const changes = audit.map((row) => (row.data as { changed: string[] }).changed);
  expect(changes).toHaveLength(2);
  expect(changes).toContainEqual(["isEnabled"]);
  expect(changes).toContainEqual(["url"]);
});

test("a notice reaches only the integrations of its vendor, its mode and its type", async () => {
  await reset();
  const mine = tenant();
  const other = tenant();
  const { routes, deps } = fakeDeps();
  await vendorWith(harness, ["owner"]).then(() => undefined);
  const subscribed = (await connect(routes, mine.principal())).body;
  const wrongType = (await connect(routes, mine.principal(), { eventTypes: ["usage.limit_reached"] })).body;
  const liveOne = (await connect(routes, mine.principal({ mode: "live" }))).body;
  const foreign = (await connect(routes, other.principal())).body;
  const paused = (await connect(routes, mine.principal())).body;
  await routes.request(mine.principal(), "PATCH", `/v1/chat-integrations/${paused.id}`, { isEnabled: false });
  await emit(harness, mine.vendorId, "order.mismatch", { mode: "test" });
  await fanOutPendingEvents(deps);
  expect(await messagesOf(subscribed.id)).toHaveLength(1);
  for (const integration of [wrongType, liveOne, foreign, paused]) {
    expect(await messagesOf(integration.id)).toHaveLength(0);
  }
  await emit(harness, mine.vendorId, "order.mismatch", { mode: "live" });
  await fanOutPendingEvents(deps);
  expect(await messagesOf(liveOne.id)).toHaveLength(1);
  expect(await messagesOf(subscribed.id)).toHaveLength(1);
});

test("each provider gets its own payload, with the test mark and no mentions", async () => {
  await reset();
  const { vendorId, principal } = tenant();
  const { routes, deps } = fakeDeps();
  await connect(routes, principal());
  await connect(routes, principal(), { provider: "discord", url: DISCORD_URL });
  await connect(routes, principal(), { provider: "teams", url: TEAMS_URL });
  await emit(harness, vendorId, "order.mismatch", { mode: "test" });
  await fanOutPendingEvents(deps);
  await sweepChatMessages(deps);
  const by = (host: string) => received.find((item) => item.host.startsWith(host));
  const slack = JSON.parse(by("hooks.slack.com")?.body ?? "{}");
  expect(slack.text).toContain("[Test] ");
  expect(slack.attachments[0].color).toBe("#D93025");
  expect(slack.attachments[0].fields.length).toBeGreaterThan(0);
  expect(by("hooks.slack.com")?.url).toBe("/services/T000/B000/SECRETSLACKTOKEN");
  const discord = JSON.parse(by("discord.com")?.body ?? "{}");
  expect(discord.allowed_mentions).toEqual({ parse: [] });
  expect(discord.embeds[0].title).toContain("[Test] ");
  const teams = JSON.parse(by(TEAMS_HOST)?.body ?? "{}");
  expect(teams.attachments[0].contentType).toBe("application/vnd.microsoft.card.adaptive");
  expect(teams.attachments[0].content.body[0].text).toContain("[Test] ");
  const sent = await harness.db.select().from(chatMessages).where(eq(chatMessages.vendorId, vendorId));
  expect(sent.every((message) => message.status === "sent" && message.sentAt !== null)).toBe(true);
});

test("a message is written in the default language of the vendor", async () => {
  await reset();
  const { vendorId, principal } = tenant();
  const { routes, deps } = fakeDeps();
  await connect(routes, principal());
  await harness.sql`insert into vendor_settings (vendor_id, key, value) values (${vendorId}, 'locales.default', '"es"'::jsonb)
    on conflict (vendor_id, key) do update set value = excluded.value`;
  await emit(harness, vendorId, "order.mismatch", { mode: "test" });
  await fanOutPendingEvents(deps);
  await sweepChatMessages(deps);
  const slack = JSON.parse(received[0]?.body ?? "{}");
  expect(slack.text).toMatch(/necesita atenci.n/);
});

test("a server error is retried with backoff until the attempts run out, then the message is dead", async () => {
  await reset();
  const { vendorId, principal } = tenant();
  const { routes, deps } = fakeDeps();
  const { body } = await connect(routes, principal());
  await harness.sql`insert into instance_settings (key, value) values ('chat.maxAttempts', '2'::jsonb)
    on conflict (key) do update set value = excluded.value`;
  try {
    await emit(harness, vendorId, "order.mismatch", { mode: "test" });
    await fanOutPendingEvents(deps);
    status = 500;
    await sweepChatMessages(deps);
    const [first] = await messagesOf(body.id);
    expect(first).toMatchObject({ status: "pending", attempts: 1, lastError: "http_500" });
    expect(first?.nextAttemptAt.getTime()).toBeGreaterThan(harness.clock.now().getTime());
    expect(await sweepChatMessages(deps)).toBe(0);
    harness.clock.advance(60_000);
    await sweepChatMessages(deps);
    expect((await messagesOf(body.id))[0]).toMatchObject({ status: "dead", attempts: 2 });
    const integration = (await routes.request(principal(), "GET", `/v1/chat-integrations/${body.id}`)).json as Created;
    expect(integration.errorCode).toBeNull();
  } finally {
    await harness.sql`delete from instance_settings where key = 'chat.maxAttempts'`;
  }
});

test("a rate limit waits for the time the provider asks", async () => {
  await reset();
  const { vendorId, principal } = tenant();
  const { routes, deps } = fakeDeps();
  const { body } = await connect(routes, principal());
  await emit(harness, vendorId, "order.mismatch", { mode: "test" });
  await fanOutPendingEvents(deps);
  status = 429;
  retryAfter = "120";
  await sweepChatMessages(deps);
  const [message] = await messagesOf(body.id);
  expect(message?.status).toBe("pending");
  expect((message?.nextAttemptAt.getTime() ?? 0) - harness.clock.now().getTime()).toBe(120_000);
});

test("an address the provider no longer knows breaks the integration once, tells the admins and stops queueing", async () => {
  await reset();
  const lab = await vendorWith(harness, ["owner"]);
  const principal = lab.as("owner");
  const { routes, deps } = fakeDeps();
  const { body } = await connect(routes, principal);
  await emit(harness, lab.vendorId, "order.mismatch", { mode: "test", dedupeKey: "one" });
  await emit(harness, lab.vendorId, "order.mismatch", { mode: "test", dedupeKey: "two" });
  await fanOutPendingEvents(deps);
  status = 404;
  await sweepChatMessages(deps);
  const messages = await messagesOf(body.id);
  expect(messages.every((message) => message.status === "dead")).toBe(true);
  const integration = (await routes.request(principal, "GET", `/v1/chat-integrations/${body.id}`)).json as Created;
  expect(integration.errorCode).toBe("webhook_not_found");
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, lab.vendorId), eq(notificationEvents.type, "chat.integration_failed")));
  expect(notices).toHaveLength(1);
  await emit(harness, lab.vendorId, "order.mismatch", { mode: "test", dedupeKey: "three" });
  await fanOutPendingEvents(deps);
  expect(await messagesOf(body.id)).toHaveLength(2);
  const fixed = await routes.request(principal, "PATCH", `/v1/chat-integrations/${body.id}`, { url: SLACK_URL });
  expect((fixed.json as Created).errorCode).toBeNull();
});

test("a message the provider rejects is dropped without breaking the integration", async () => {
  await reset();
  const { vendorId, principal } = tenant();
  const { routes, deps } = fakeDeps();
  const { body } = await connect(routes, principal());
  await emit(harness, vendorId, "order.mismatch", { mode: "test" });
  await fanOutPendingEvents(deps);
  status = 400;
  await sweepChatMessages(deps);
  expect((await messagesOf(body.id))[0]).toMatchObject({ status: "dead", lastError: "http_400" });
  const integration = (await routes.request(principal(), "GET", `/v1/chat-integrations/${body.id}`)).json as Created;
  expect(integration.errorCode).toBeNull();
});

test("the test message says if the channel works and clears an old error", async () => {
  await reset();
  const { principal } = tenant();
  const { routes } = fakeDeps();
  const { body } = await connect(routes, principal());
  status = 404;
  const failed = await routes.request(principal(), "POST", `/v1/chat-integrations/${body.id}/test`);
  expect(failed.json).toEqual({ ok: false, code: "broken" });
  const kept = (await routes.request(principal(), "GET", `/v1/chat-integrations/${body.id}`)).json as Created;
  expect(kept.errorCode).toBeNull();
  status = 200;
  const worked = await routes.request(principal(), "POST", `/v1/chat-integrations/${body.id}/test`);
  expect(worked.json).toEqual({ ok: true, code: null });
  expect(JSON.parse(received.at(-1)?.body ?? "{}").text).toContain("Test message");
});

test("a test message to an address on a private network is never sent, breaks the integration and tells the admins", async () => {
  await reset();
  const lab = await vendorWith(harness, ["owner"]);
  const principal = lab.as("owner");
  const { routes } = fakeDeps("10.1.2.3");
  const { body } = await connect(routes, principal);
  const tested = await routes.request(principal, "POST", `/v1/chat-integrations/${body.id}/test`);
  expect(tested.json).toEqual({ ok: false, code: "broken" });
  expect(received).toHaveLength(0);
  const integration = (await routes.request(principal, "GET", `/v1/chat-integrations/${body.id}`)).json as Created;
  expect(integration.errorCode).toBe("address_not_allowed");
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, lab.vendorId), eq(notificationEvents.type, "chat.integration_failed")));
  expect(notices).toHaveLength(1);
  await routes.request(principal, "POST", `/v1/chat-integrations/${body.id}/test`);
  const again = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, lab.vendorId), eq(notificationEvents.type, "chat.integration_failed")));
  expect(again).toHaveLength(1);
});

test("another vendor and the other mode cannot read, change, test or delete an integration", async () => {
  const mine = tenant();
  const other = tenant();
  const { routes } = fakeDeps();
  const { body } = await connect(routes, mine.principal());
  const path = `/v1/chat-integrations/${body.id}`;
  for (const stranger of [other.principal(), mine.principal({ mode: "live" })]) {
    expect((await routes.request(stranger, "GET", path)).status).toBe(404);
    expect((await routes.request(stranger, "PATCH", path, { name: "Mine now" })).status).toBe(404);
    expect((await routes.request(stranger, "POST", `${path}/test`)).status).toBe(404);
    expect((await routes.request(stranger, "DELETE", path)).status).toBe(404);
  }
  expect((await routes.request(mine.principal(), "DELETE", path)).status).toBe(200);
});

test("old message records are purged by the retention of the vendor", async () => {
  await reset();
  const { vendorId, principal } = tenant();
  const { routes, deps } = fakeDeps();
  const { body } = await connect(routes, principal());
  await emit(harness, vendorId, "order.mismatch", { mode: "test" });
  await fanOutPendingEvents(deps);
  await sweepChatMessages(deps);
  expect(await purgeChatMessages(deps)).toBe(0);
  harness.clock.advance(31 * 86_400_000);
  await purgeChatMessages(deps);
  expect(await messagesOf(body.id)).toHaveLength(0);
});

test("Contact sales also reaches a chat channel and the own webhook when they are configured", async () => {
  await reset();
  const { vendorId } = tenant();
  const { routes, deps } = fakeDeps();
  const shop = await publicShop(harness, vendorId, { contactSalesEnabled: true });
  const channel = (await connect(routes, shop.owner, { eventTypes: [] })).body;
  const stranger = (await connect(routes, tenant().principal())).body;
  const refused = await routes.request(shop.owner, "PATCH", `/v1/store-settings/${shop.productId}`, {
    contactSales: { emails: [], chatIntegrationIds: [stranger.id] },
  });
  expect(refused.status).toBe(404);
  const saved = await routes.request(shop.owner, "PATCH", `/v1/store-settings/${shop.productId}`, {
    contactSales: { emails: ["sales@acme.test"], chatIntegrationIds: [channel.id] },
  });
  expect(saved.status).toBe(200);
  expect((saved.json as { contactSales: unknown }).contactSales).toEqual({
    emails: ["sales@acme.test"],
    chatIntegrationIds: [channel.id],
  });
  const hook = await routes.request(shop.owner, "POST", "/v1/webhooks", {
    url: "https://hooks.slack.com/own",
    events: ["sales.contact_requested"],
  });
  expect(hook.status).toBe(201);
  const sent = await shop.post(`/v1/public/products/${shop.slug}/sales-contacts`, {
    name: "Ada Lovelace",
    email: "ada@globex.test",
  });
  expect(sent.status).toBe(202);
  expect(await messagesOf(channel.id)).toHaveLength(1);
  expect(await messagesOf(stranger.id)).toHaveLength(0);
  await sweepChatMessages(deps);
  expect(JSON.parse(received.at(-1)?.body ?? "{}").text).toContain("Ada Lovelace");
  const deliveries = await harness.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.vendorId, vendorId));
  expect(deliveries).toHaveLength(1);
  await fanOutPendingEvents(deps);
  expect(await messagesOf(channel.id)).toHaveLength(1);
});

test("Contact sales can be turned on with only a chat channel as destination", async () => {
  const { vendorId } = tenant();
  const { routes } = fakeDeps();
  const shop = await publicShop(harness, vendorId, { contactSalesEnabled: false });
  const turnOn = () =>
    routes.request(shop.owner, "PATCH", `/v1/store-settings/${shop.productId}`, { contactSalesEnabled: true });
  const missing = await turnOn();
  expect(missing.status).toBe(409);
  const channel = (await connect(routes, shop.owner)).body;
  await routes.request(shop.owner, "PATCH", `/v1/store-settings/${shop.productId}`, {
    contactSales: { emails: [], chatIntegrationIds: [channel.id] },
  });
  expect((await turnOn()).status).toBe(200);
});

test("a failed payment waits for the daily digest and a critical notice does not", async () => {
  await reset();
  const lab = await vendorWith(harness, ["owner"]);
  const { deps } = fakeDeps();
  await emit(harness, lab.vendorId, "payment.failed", { mode: "live" });
  await emit(harness, lab.vendorId, "order.mismatch", { mode: "live" });
  await fanOutPendingEvents(deps);
  const rows = await harness.db
    .select({ type: notificationEvents.type, sendAfter: notificationDeliveries.sendAfter })
    .from(notificationDeliveries)
    .innerJoin(notificationEvents, eq(notificationEvents.id, notificationDeliveries.notificationEventId))
    .where(eq(notificationDeliveries.vendorId, lab.vendorId));
  const after = (type: string) => rows.find((row) => row.type === type)?.sendAfter.toISOString();
  expect(after("payment.failed")).toBe("2026-01-01T09:00:00.000Z");
  expect(after("order.mismatch")).toBe("2026-01-01T00:00:00.000Z");
});
