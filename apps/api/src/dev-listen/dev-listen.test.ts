import { afterAll, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { webhookEnvelopeSchema } from "@marquekey/contracts/webhook";
import { createDb } from "@marquekey/db";
import { apiKeys } from "@marquekey/db/api-keys";
import { devListenSecrets, devListenSessions } from "@marquekey/db/dev-listen";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { vendorSettings } from "@marquekey/db/settings";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { pgFailure } from "@marquekey/db/testing/pg-errors";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { webhookDeliveries } from "@marquekey/db/webhooks";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import type { App } from "../infra/context.ts";
import { createDeps } from "../infra/deps.ts";
import { silentLog } from "../infra/logger.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { sweepWebhooks } from "../webhooks/webhooks.deliver.ts";
import { purges } from "./dev-listen.purge.ts";
import { expireListenSessions } from "./dev-listen.service.ts";

const harness = useHarness("dev_listen");
const random = seededRandom("dev-listen");
const WAIT_MS = 10_000;

interface StreamEvent {
  id: string;
  event: string;
  data: string;
}

class EventStream {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = "";
  private lastId = "";

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  async next(): Promise<StreamEvent> {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      const end = this.buffer.indexOf("\n\n");
      if (end >= 0) {
        const block = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        const fields = block.split("\n").filter((line) => !line.startsWith(":"));
        if (fields.length === 0) {
          continue;
        }
        const field = (name: string) =>
          fields.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2) ?? undefined;
        this.lastId = field("id") ?? this.lastId;
        return { id: this.lastId, event: field("event") ?? "message", data: field("data") ?? "" };
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new Error("no event arrived in time");
      }
      const chunk = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("no event arrived in time")), left)),
      ]);
      if (chunk.done) {
        throw new Error("the stream ended");
      }
      this.buffer += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  close() {
    return this.reader.cancel();
  }
}

const open: EventStream[] = [];
const pools: { close: () => Promise<void> }[] = [];

afterAll(async () => {
  await Promise.allSettled(open.map((stream) => stream.close()));
  await Promise.allSettled(pools.map((pool) => pool.close()));
});

async function listen(headers: Record<string, string>, query = "", options: { lastEventId?: string; app?: App } = {}) {
  const response = await (options.app ?? harness.app).request(`/v1/dev/listen${query}`, {
    headers: {
      ...headers,
      [CLIENT_IP_HEADER]: "203.0.113.10",
      ...(options.lastEventId ? { "last-event-id": options.lastEventId } : {}),
    },
  });
  if (response.status !== 200 || !response.body) {
    return { status: response.status, json: await response.json(), stream: null };
  }
  const stream = new EventStream(response.body);
  open.push(stream);
  const ready = await stream.next();
  return { status: 200, json: null, stream, ready, readyData: JSON.parse(ready.data) as ReadyData };
}

interface ReadyData {
  sessionId: string;
  secret: string;
  events: string[];
  productIds: string[] | null;
  resumed: boolean;
}

interface Delivered {
  deliveryId: string;
  type: string;
  synthetic: boolean;
  body: string;
  signature: string;
}

async function vendorWithProduct(extra: Partial<TestPrincipal> = {}) {
  const principal = harness.principal({ credential: "api_key", ...extra });
  const headers = await harness.credentialHeaders(principal);
  const productId = fixtureId(random, "prod_");
  const ctx = createFixtureContext(harness.sql, {
    seed: `dev-listen:${productId}`,
    tenant: { vendorId: principal.vendorId, productId, mode: "test", resellerId: null },
  });
  await makeProduct(ctx);
  return { principal, headers, ctx, productId };
}

function verify(secret: string, header: string, body: string): boolean {
  const parts = header.split(",");
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2) ?? "";
  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return parts.some((part) => part === `v1=${expected}`);
}

const delivered = (event: StreamEvent) => JSON.parse(event.data) as Delivered;

const post = (headers: Record<string, string>, path: string, body?: unknown, app: App = harness.app) =>
  app.request(path, {
    method: "POST",
    headers: { ...headers, [CLIENT_IP_HEADER]: "203.0.113.10", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test("a test event arrives signed with the session secret and its result lands in the CLI history", async () => {
  const { headers, ctx, productId } = await vendorWithProduct();
  const opened = await listen(headers, "?events=license.*");
  expect(opened.readyData?.secret.startsWith("mk_whsec_")).toBe(true);
  expect(opened.readyData?.events).toContain("license.created");
  expect(opened.readyData?.events.every((name) => name.startsWith("license."))).toBe(true);
  const event = await makeEvent(ctx, { action: "license.created", at: harness.clock.now() });
  const arrived = await opened.stream?.next();
  expect(arrived?.event).toBe("delivery");
  expect(arrived?.id).toStartWith(`${opened.readyData?.sessionId}:`);
  const message = delivered(arrived as StreamEvent);
  expect(message.synthetic).toBe(false);
  expect(verify(opened.readyData?.secret ?? "", message.signature, message.body)).toBe(true);
  const envelope = webhookEnvelopeSchema.parse(JSON.parse(message.body));
  expect(envelope).toMatchObject({ id: event.id, type: "license.created", mode: "test", productId });

  const result = await post(headers, `/v1/dev/listen-deliveries/${message.deliveryId}/result`, { status: 204 });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ target: "cli", status: "delivered", lastResponseCode: 204 });
  const history = await harness.app.request("/v1/dev/listen-deliveries", {
    headers: { ...headers, [CLIENT_IP_HEADER]: "203.0.113.10" },
  });
  const page = (await history.json()) as { data: { id: string; target: string; eventAction: string }[] };
  expect(page.data).toEqual([
    expect.objectContaining({ id: message.deliveryId, target: "cli", eventAction: "license.created" }),
  ]);
});

test("internal events never reach a listen session and the webhook sweep leaves its deliveries alone", async () => {
  const { principal, headers, ctx } = await vendorWithProduct();
  const opened = await listen(headers);
  expect(opened.readyData?.events).not.toContain("api_key.created");
  await makeEvent(ctx, { action: "api_key.created", at: harness.clock.now() });
  await makeEvent(ctx, { action: "customer.created", at: harness.clock.now() });
  const arrived = delivered((await opened.stream?.next()) as StreamEvent);
  expect(arrived.type).toBe("customer.created");
  await sweepWebhooks(harness.deps);
  const rows = await harness.db
    .select({ status: webhookDeliveries.status, attempts: webhookDeliveries.attempts })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.vendorId, principal.vendorId));
  expect(rows).toEqual([{ status: "pending", attempts: 0 }]);
});

test("reconnecting with Last-Event-ID resends what was not acknowledged, and only that", async () => {
  const { headers, ctx } = await vendorWithProduct();
  const first = await listen(headers);
  await makeEvent(ctx, { action: "license.created", at: harness.clock.now() });
  await makeEvent(ctx, { action: "license.updated", at: harness.clock.now() });
  const acknowledged = delivered((await first.stream?.next()) as StreamEvent);
  const unacknowledged = delivered((await first.stream?.next()) as StreamEvent);
  expect(
    (await post(headers, `/v1/dev/listen-deliveries/${acknowledged.deliveryId}/result`, { status: 200 })).status,
  ).toBe(200);
  await first.stream?.close();

  const again = await listen(headers, "", {
    lastEventId: `${first.readyData?.sessionId}:${unacknowledged.deliveryId}`,
  });
  expect(again.readyData).toMatchObject({ sessionId: first.readyData?.sessionId, resumed: true });
  expect(again.readyData?.secret).toBe(first.readyData?.secret ?? "");
  const resent = delivered((await again.stream?.next()) as StreamEvent);
  expect(resent.deliveryId).toBe(unacknowledged.deliveryId);
  expect(verify(again.readyData?.secret ?? "", resent.signature, resent.body)).toBe(true);
});

test("an unknown or foreign Last-Event-ID opens a new session, an ended one answers listen_session_ended", async () => {
  const other = await vendorWithProduct();
  const foreign = await listen(other.headers);
  const { headers } = await vendorWithProduct();
  const fresh = await listen(headers, "", { lastEventId: foreign.readyData?.sessionId ?? "" });
  expect(fresh.readyData?.resumed).toBe(false);
  expect(fresh.readyData?.sessionId).not.toBe(foreign.readyData?.sessionId);
  await fresh.stream?.close();
  harness.clock.advance(2 * 3_600_000);
  const late = await listen(headers, "", { lastEventId: fresh.readyData?.sessionId ?? "" });
  expect(late.status).toBe(410);
  expect(late.json).toMatchObject({ code: "listen_session_ended" });
});

test("live mode is refused by the route and by the check of the table", async () => {
  const principal = harness.principal({ credential: "api_key", mode: "live" });
  const headers = await harness.credentialHeaders(principal);
  const refused = await listen(headers);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "listen_test_only" });
  const [key] = await harness.db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(eq(apiKeys.vendorId, principal.vendorId));
  const now = harness.clock.now();
  const failure = await pgFailure(
    harness.db.insert(devListenSessions).values({
      id: fixtureId(random, "lst_"),
      vendorId: principal.vendorId,
      mode: "live",
      apiKeyId: key?.id ?? "",
      events: ["license.created"],
      connectedAt: now,
      lastSeenAt: now,
    }),
  );
  expect(failure?.constraint).toBe("dev_listen_sessions_mode");
});

test("a second API replica on the same database delivers to the stream it holds", async () => {
  const { headers, ctx } = await vendorWithProduct();
  const replica = createDb(harness.config.DATABASE_URL, { max: 4 });
  pools.push(replica);
  const replicaDeps = createDeps(harness.config, replica.db, {
    now: harness.clock.now,
    log: silentLog,
    listen: replica.listen,
  });
  const { app } = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, replicaDeps);
  const opened = await listen(headers, "", { app });
  const event = await makeEvent(ctx, { action: "license.created", at: harness.clock.now() });
  const message = delivered((await opened.stream?.next()) as StreamEvent);
  expect(JSON.parse(message.body)).toMatchObject({ id: event.id });
  const result = await post(headers, `/v1/dev/listen-deliveries/${message.deliveryId}/result`, { status: 500 });
  expect(await result.json()).toMatchObject({ status: "dead", lastResponseCode: 500, lastError: "http_status" });
});

test("the secret is stable per credential, changes only with rotate-secret and differs between credentials", async () => {
  const { principal, headers } = await vendorWithProduct();
  const first = await listen(headers);
  const second = await listen(headers);
  expect(second.readyData?.secret).toBe(first.readyData?.secret ?? "");
  expect((await post(headers, "/v1/dev/listen/rotate-secret")).status).toBe(200);
  const rotated = await listen(headers);
  expect(rotated.readyData?.secret).not.toBe(first.readyData?.secret ?? "");
  const otherHeaders = await harness.credentialHeaders({ ...principal, credential: "cli", modeMax: "test" });
  const other = await listen(otherHeaders);
  expect(other.readyData?.secret).not.toBe(rotated.readyData?.secret ?? "");
  const stored = await harness.db
    .select({ kind: devListenSecrets.credentialKind })
    .from(devListenSecrets)
    .where(eq(devListenSecrets.vendorId, principal.vendorId));
  expect(stored.map((row) => row.kind).sort()).toEqual(["api_key", "cli"]);
});

test("past devListen.maxSessionsPerCredential the oldest session is closed", async () => {
  const { principal, headers } = await vendorWithProduct();
  await harness.db
    .insert(vendorSettings)
    .values({ vendorId: principal.vendorId, key: "devListen.maxSessionsPerCredential", value: 1 });
  const oldest = await listen(headers);
  const newest = await listen(headers);
  expect((await oldest.stream?.next())?.event).toBe("ended");
  const rows = await harness.db
    .select({ id: devListenSessions.id, endedAt: devListenSessions.endedAt })
    .from(devListenSessions)
    .where(eq(devListenSessions.vendorId, principal.vendorId));
  expect(rows.find((row) => row.id === oldest.readyData?.sessionId)?.endedAt).not.toBeNull();
  expect(rows.find((row) => row.id === newest.readyData?.sessionId)?.endedAt).toBeNull();
});

test("trigger sends a synthetic signed event through the session without writing any event", async () => {
  const { principal, headers, productId } = await vendorWithProduct();
  const opened = await listen(headers, `?productId=${productId}&events=license.created`);
  const before = await harness.db.select({ id: events.id }).from(events).where(eq(events.vendorId, principal.vendorId));
  const triggered = await post(headers, "/v1/dev/listen/trigger", { event: "license.created", productId });
  expect(await triggered.json()).toEqual({ sessions: 1 });
  const message = delivered((await opened.stream?.next()) as StreamEvent);
  expect(message).toMatchObject({ type: "license.created", synthetic: true });
  expect(verify(opened.readyData?.secret ?? "", message.signature, message.body)).toBe(true);
  expect(webhookEnvelopeSchema.parse(JSON.parse(message.body))).toMatchObject({ productId, mode: "test" });
  const after = await harness.db.select({ id: events.id }).from(events).where(eq(events.vendorId, principal.vendorId));
  expect(after.length).toBe(before.length);
  const unsubscribed = await post(headers, "/v1/dev/listen/trigger", { event: "license.updated", productId });
  expect(await unsubscribed.json()).toEqual({ sessions: 0 });
});

test("the expire job ends idle sessions, gives up their pending deliveries and drops secrets of revoked keys", async () => {
  const { principal, headers, ctx } = await vendorWithProduct();
  const opened = await listen(headers);
  await makeEvent(ctx, { action: "license.created", at: harness.clock.now() });
  await opened.stream?.next();
  await opened.stream?.close();
  harness.clock.advance(3_600_000 + 1_000);
  expect(await expireListenSessions(harness.deps)).toBeGreaterThanOrEqual(1);
  const [session] = await harness.db
    .select({ endedAt: devListenSessions.endedAt })
    .from(devListenSessions)
    .where(eq(devListenSessions.id, opened.readyData?.sessionId ?? ""));
  expect(session?.endedAt).not.toBeNull();
  const deliveries = await harness.db
    .select({ status: webhookDeliveries.status, lastError: webhookDeliveries.lastError })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.vendorId, principal.vendorId));
  expect(deliveries).toEqual([{ status: "dead", lastError: "listen_ended" }]);
  await harness.db
    .update(apiKeys)
    .set({ revokedAt: harness.clock.now() })
    .where(eq(apiKeys.vendorId, principal.vendorId));
  await expireListenSessions(harness.deps);
  const secrets = await harness.db
    .select({ id: devListenSecrets.credentialId })
    .from(devListenSecrets)
    .where(and(eq(devListenSecrets.vendorId, principal.vendorId), eq(devListenSecrets.mode, "test")));
  expect(secrets).toEqual([]);
});

test("the expire job ends sessions whose holder lost the role or whose key lost the scope", async () => {
  const demoted = await vendorWithProduct({ credential: "cookie", role: "developer" });
  const narrowed = await vendorWithProduct({ role: "developer" });
  const kept = await vendorWithProduct({ role: "developer" });
  const sessions = [await listen(demoted.headers), await listen(narrowed.headers), await listen(kept.headers)];
  await harness.db
    .update(memberships)
    .set({ role: "viewer" })
    .where(eq(memberships.vendorId, demoted.principal.vendorId));
  await harness.db
    .update(apiKeys)
    .set({ scopes: ["webhooks:read"] })
    .where(eq(apiKeys.vendorId, narrowed.principal.vendorId));
  await expireListenSessions(harness.deps);
  expect((await sessions[0]?.stream?.next())?.event).toBe("ended");
  expect((await sessions[1]?.stream?.next())?.event).toBe("ended");
  const [open] = await harness.db
    .select({ endedAt: devListenSessions.endedAt })
    .from(devListenSessions)
    .where(eq(devListenSessions.id, sessions[2]?.readyData?.sessionId ?? ""));
  expect(open?.endedAt).toBeNull();
});

test("ending a session closes its stream, keeps its deliveries and is idempotent", async () => {
  const { principal, headers, ctx } = await vendorWithProduct();
  const opened = await listen(headers);
  await makeEvent(ctx, { action: "license.created", at: harness.clock.now() });
  await opened.stream?.next();
  const path = `/v1/dev/listen/${opened.readyData?.sessionId}`;
  const remove = () =>
    harness.app.request(path, { method: "DELETE", headers: { ...headers, [CLIENT_IP_HEADER]: "203.0.113.10" } });
  expect((await remove()).status).toBe(200);
  expect((await opened.stream?.next())?.event).toBe("ended");
  expect((await remove()).status).toBe(200);
  const kept = await harness.db
    .select({ status: webhookDeliveries.status })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.vendorId, principal.vendorId));
  expect(kept).toEqual([{ status: "dead" }]);
  const ended = await harness.db
    .select({ action: events.action })
    .from(events)
    .where(and(eq(events.vendorId, principal.vendorId), eq(events.action, "dev_listen.ended")));
  expect(ended.length).toBe(1);
});

test("clearing test data removes the listen sessions and secrets of the vendor", async () => {
  const { principal, headers } = await vendorWithProduct();
  const opened = await listen(headers);
  await opened.stream?.close();
  const scope = { vendorId: principal.vendorId, productId: null, mode: "test", at: harness.clock.now() };
  const removed = await harness.db.transaction(async (tx) => {
    const counts: number[] = [];
    for (const purge of purges) {
      counts.push(await purge.run(tx, scope, 100, { remember: () => {}, recall: () => [] }));
    }
    return counts;
  });
  expect(removed).toEqual([1, 1]);
  const left = await harness.db
    .select({ id: devListenSessions.id })
    .from(devListenSessions)
    .where(eq(devListenSessions.vendorId, principal.vendorId));
  expect(left).toEqual([]);
});
