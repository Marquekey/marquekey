import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { auditSettings } from "@marquekey/db/enterprise/audit";
import { siemDestinations } from "@marquekey/db/enterprise/siem";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { instanceSettings } from "@marquekey/db/settings";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { addSeconds } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { createTestCa } from "../../infra/outbound-http.test-ca.ts";
import { createOutboundHttp, isPrivateAddress, isPublicAddress } from "../../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { sweepSiem } from "./siem.deliver.ts";
import { SIEM_PROVIDER_ADAPTERS, type SiemDocument } from "./siem.providers.ts";

const random = seededRandom("siem");
const harness = useHarness("siem");
const PUBLIC_IP = "93.184.216.34";
const HOST = "siem.example.test";

interface Received {
  headers: IncomingMessage["headers"];
  body: string;
}

const ca = await createTestCa();
const material = await ca.issue(HOST);
const received: Received[] = [];
let status = 200;
const server = createHttpsServer(material, (request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    received.push({ headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
    response.statusCode = status;
    response.end("ok");
  });
});
let port = 0;
let resolved: string[] = [PUBLIC_IP];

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

afterEach(() => {
  received.length = 0;
  status = 200;
  resolved = [PUBLIC_IP];
});

function fakeDeps() {
  const outbound = createOutboundHttp({
    resolve: async () => resolved,
    isAllowed: (address, allowPrivate) => isPublicAddress(address) || (allowPrivate && isPrivateAddress(address)),
    connectTo: () => ({ host: "127.0.0.1", port }),
    plainHttpAllowlist: new Set(),
    ca: ca.certificate,
    limits: async () => ({ timeoutMs: 3000, maxBytes: 4096, maxRedirects: 0 }),
  });
  const deps: Deps = { ...harness.deps, outbound };
  return { deps, routes: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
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
    slug: `siem-${counter++}`,
    name: "SIEM product",
  });
  expect(created.status).toBe(201);
  return (created.json as { id: string }).id;
}

function contextOf(
  vendorId: string,
  productId: string,
  mode: "test" | "live" = "live",
  resellerId: string | null = null,
): FixtureContext {
  return createFixtureContext(harness.sql, {
    seed: `siem:${counter++}`,
    tenant: { vendorId, productId, mode, resellerId },
  });
}

const before = (seconds: number) => addSeconds(FIXED_NOW, -seconds);

async function emit(ctx: FixtureContext, seconds: number, action = "license.created", extra: object = {}) {
  return makeEvent(ctx, { at: before(seconds), action, data: { fixture: true }, ...extra });
}

interface Created {
  id: string;
  status: string;
}

async function createDestination(
  routes: { request: typeof harness.request },
  principal: TestPrincipal,
  extra: Record<string, unknown> = {},
) {
  const response = await routes.request(principal, "POST", "/v1/siem/destinations", {
    name: "Test sink",
    provider: "http",
    config: { url: `https://${HOST}/ingest` },
    secrets: {},
    ...extra,
  });
  return { response, body: response.json as Created };
}

interface Sent {
  id: string;
  vendorId: string;
  data: { fixture?: boolean };
}

function documentsOf(hit: Received): Sent[] {
  return JSON.parse(hit.body) as Sent[];
}

function hitsOf(vendorId: string): Received[] {
  return received.filter((hit) => documentsOf(hit).some((document) => document.vendorId === vendorId));
}

function fixturesOf(hits: Received[]): string[] {
  return hits.flatMap((hit) =>
    documentsOf(hit)
      .filter((document) => document.data.fixture)
      .map((document) => document.id),
  );
}

function idsReceived(vendorId: string): string[] {
  return fixturesOf(hitsOf(vendorId));
}

async function rowOf(id: string) {
  const [row] = await harness.db.select().from(siemDestinations).where(eq(siemDestinations.id, id));
  if (!row) {
    throw new Error("missing destination");
  }
  return row;
}

test("a destination is created with its secret sealed and the secret is never returned", async () => {
  const { owner, vendorId } = tenant();
  const { routes } = fakeDeps();
  const { response, body } = await createDestination(routes, owner(), {
    secrets: { headerValue: "Bearer super-secret-value", hmacSecret: "hmac-secret-value" },
    config: { url: `https://${HOST}/ingest`, headerName: "Authorization" },
  });
  expect(response.status).toBe(201);
  const row = await rowOf(body.id);
  expect(row.secretEnc.startsWith("v2.")).toBe(true);
  expect(row.secretEnc).not.toContain("super-secret-value");
  expect(row.cursorEventId).toBe("");
  for (const call of [
    await routes.request(owner(), "GET", "/v1/siem/destinations"),
    await routes.request(owner(), "GET", `/v1/siem/destinations/${body.id}`),
    response,
  ]) {
    expect(call.text).not.toContain("super-secret-value");
    expect(call.text).not.toContain("hmac-secret-value");
    expect(call.text).not.toContain("secretEnc");
  }
  const audit = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "siem.destination_created")));
  expect(audit).toHaveLength(1);
  expect(JSON.stringify(audit)).not.toContain("super-secret-value");
});

test("addresses on private networks, credentials in the URL and fields of another provider are refused", async () => {
  const { owner } = tenant();
  const { routes } = fakeDeps();
  const cases: [Record<string, unknown>, string][] = [
    [{ config: { url: "https://127.0.0.1/ingest" } }, "config"],
    [{ config: { url: "http://siem.example.test/ingest" } }, "config"],
    [{ config: { url: "https://user:pass@siem.example.test/ingest" } }, "config.url"],
    [{ config: { url: `https://${HOST}/ingest`, site: "datadoghq.com" } }, "config"],
    [{ config: { url: `https://${HOST}/ingest`, headerName: "X-Key" } }, "config.headerName"],
    [{ secrets: { token: "abc" } }, "secrets"],
  ];
  for (const [extra] of cases.map((item) => [item[0]] as const)) {
    const refused = await createDestination(routes, owner(), extra);
    expect(refused.response.status, JSON.stringify(extra)).toBe(422);
    expect((refused.response.json as { code: string }).code).toBe("siem_destination_invalid");
  }
  expect((await routes.request(owner(), "GET", "/v1/siem/destinations")).json).toMatchObject({ data: [] });
});

test("an http destination receives live events in order, filtered by action and product, once", async () => {
  const { owner, vendorId } = tenant();
  const productA = await newProduct(owner());
  const productB = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const labelled = (label: string) => ({
    config: { url: `https://${HOST}/ingest`, headerName: "X-Dest" },
    secrets: { headerValue: label },
  });
  const all = (await createDestination(routes, owner(), labelled("all"))).body;
  const onlyA = (
    await createDestination(routes, owner(), {
      ...labelled("onlyA"),
      productIds: [productA],
      eventFilter: ["license.*"],
    })
  ).body;
  const first = await emit(contextOf(vendorId, productA), 900, "license.created");
  const second = await emit(contextOf(vendorId, productB), 800, "activation.created");
  const third = await emit(contextOf(vendorId, productA), 700, "license.revoked");
  await emit(contextOf(vendorId, productA, "test"), 650, "license.created");
  const fourth = await emit(contextOf(vendorId, productA), 600, "activation.created");
  const vendorLevel = await emit(contextOf(vendorId, productA), 500, "member.invited", { productId: null, mode: null });
  const stranger = tenant();
  const strangerProduct = await newProduct(stranger.owner());
  await emit(contextOf(stranger.vendorId, strangerProduct), 550);
  harness.clock.set(FIXED_NOW);
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(2000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  await sweepSiem(deps);
  const idsOf = (label: string) => fixturesOf(hitsOf(vendorId).filter((hit) => hit.headers["x-dest"] === label));
  expect(idsOf("all")).toEqual([first, second, third, fourth, vendorLevel].map((event) => event.id));
  expect(idsOf("onlyA")).toEqual([first, third].map((event) => event.id));
  const rowAll = await rowOf(all.id);
  const rowA = await rowOf(onlyA.id);
  expect(rowAll.cursorEventId).toBe(vendorLevel.id);
  expect(rowA.cursorEventId).toBe(vendorLevel.id);
  expect(rowAll.lockedUntil).toBeNull();
  received.length = 0;
  await sweepSiem(deps);
  expect(hitsOf(vendorId)).toHaveLength(0);
});

test("a destination starts at its creation and never exports older events unless replayed", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  harness.clock.set(FIXED_NOW);
  const old = await emit(contextOf(vendorId, productId), 3000);
  const { body } = await createDestination(routes, owner());
  harness.clock.advance(1000 * 1000);
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual([]);
  const replayed = await routes.request(
    owner(),
    "POST",
    `/v1/siem/destinations/${body.id}/replay?from=${encodeURIComponent(before(4000).toISOString())}`,
  );
  expect(replayed.status).toBe(200);
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual([old.id]);
  const future = await routes.request(
    owner(),
    "POST",
    `/v1/siem/destinations/${body.id}/replay?from=${encodeURIComponent(new Date("2030-01-01T00:00:00Z").toISOString())}`,
  );
  expect(future.status).toBe(422);
  expect((future.json as { code: string }).code).toBe("siem_replay_out_of_range");
});

test("the replay reaches back as far as the extended retention of the vendor", async () => {
  const { owner, vendorId } = tenant();
  await newProduct(owner());
  const { routes } = fakeDeps();
  harness.clock.set(FIXED_NOW);
  const { body } = await createDestination(routes, owner());
  const replay = () =>
    routes.request(
      owner(),
      "POST",
      `/v1/siem/destinations/${body.id}/replay?from=${encodeURIComponent(addSeconds(FIXED_NOW, -400 * 86_400).toISOString())}`,
    );
  const community = await replay();
  expect((community.json as { code: string }).code).toBe("siem_replay_out_of_range");
  await harness.db.insert(auditSettings).values({ vendorId, retentionDays: 1_095 });
  expect((await replay()).status).toBe(200);
});

test("an outage keeps the cursor, backs off, turns failing after the retry window and recovers without loss", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body } = await createDestination(routes, owner());
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  const sent = [
    await emit(contextOf(vendorId, productId), 900),
    await emit(contextOf(vendorId, productId), 800),
    await emit(contextOf(vendorId, productId), 700),
  ];
  status = 503;
  await sweepSiem(deps);
  let row = await rowOf(body.id);
  expect(row).toMatchObject({ status: "active", attempts: 1, lastError: "http_503", cursorEventId: "" });
  expect(row.nextAttemptAt?.getTime()).toBe(addSeconds(FIXED_NOW, 30).getTime());
  received.length = 0;
  await sweepSiem(deps);
  expect(hitsOf(vendorId)).toHaveLength(0);
  harness.clock.advance(60 * 1000);
  await sweepSiem(deps);
  row = await rowOf(body.id);
  expect(row.attempts).toBe(2);
  expect(row.nextAttemptAt?.getTime()).toBe(addSeconds(FIXED_NOW, 60 + 60).getTime());
  harness.clock.advance((24 * 3600 + 120) * 1000);
  await sweepSiem(deps);
  row = await rowOf(body.id);
  expect(row).toMatchObject({ status: "failing", cursorEventId: "" });
  const failing = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "siem.destination_failing")));
  expect(failing).toHaveLength(1);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, vendorId), eq(notificationEvents.type, "siem.destination_failing")));
  expect(notices).toHaveLength(1);
  harness.clock.advance(3 * 3600 * 1000);
  await sweepSiem(deps);
  expect((await rowOf(body.id)).status).toBe("failing");
  expect(
    await harness.db
      .select()
      .from(events)
      .where(and(eq(events.vendorId, vendorId), eq(events.action, "siem.destination_failing"))),
  ).toHaveLength(1);
  status = 200;
  received.length = 0;
  harness.clock.advance(3 * 3600 * 1000);
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual(sent.map((event) => event.id));
  row = await rowOf(body.id);
  expect(row).toMatchObject({ status: "active", attempts: 0, lastError: null, failingSince: null });
  expect(row.cursorAt?.getTime()).toBeGreaterThanOrEqual(before(700).getTime());
  expect(
    await harness.db
      .select()
      .from(events)
      .where(and(eq(events.vendorId, vendorId), eq(events.action, "siem.destination_recovered"))),
  ).toHaveLength(1);
});

test("resuming, editing or replaying a destination starts a new retry window after an old failure", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  harness.clock.set(FIXED_NOW);
  const { body } = await createDestination(routes, owner());
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  await emit(contextOf(vendorId, productId), 900);
  status = 503;
  await sweepSiem(deps);
  expect(await rowOf(body.id)).toMatchObject({ status: "active", attempts: 1, failingSince: FIXED_NOW });
  await routes.request(owner(), "POST", `/v1/siem/destinations/${body.id}/pause`);
  harness.clock.advance(3 * 86_400 * 1000);
  const resumedAt = harness.clock.now();
  const resumed = await routes.request(owner(), "POST", `/v1/siem/destinations/${body.id}/resume`);
  expect(resumed.status).toBe(200);
  expect(await rowOf(body.id)).toMatchObject({ failingSince: null, lastError: null });
  await sweepSiem(deps);
  expect(await rowOf(body.id)).toMatchObject({ status: "active", attempts: 1, failingSince: resumedAt });
  const failing = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "siem.destination_failing")));
  expect(failing).toHaveLength(0);
  const edited = await routes.request(owner(), "PATCH", `/v1/siem/destinations/${body.id}`, { name: "Renamed" });
  expect(edited.status).toBe(200);
  expect(await rowOf(body.id)).toMatchObject({ attempts: 0, failingSince: null, lastError: null });
  await sweepSiem(deps);
  expect((await rowOf(body.id)).failingSince).not.toBeNull();
  const replayed = await routes.request(
    owner(),
    "POST",
    `/v1/siem/destinations/${body.id}/replay?from=${encodeURIComponent(before(4000).toISOString())}`,
  );
  expect(replayed.status).toBe(200);
  expect(await rowOf(body.id)).toMatchObject({ attempts: 0, failingSince: null, lastError: null });
});

test("an event whose transaction commits 30 seconds late is still exported", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body } = await createDestination(routes, owner());
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  const early = await emit(contextOf(vendorId, productId), 600);
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual([early.id]);
  const late = await emit(contextOf(vendorId, productId), 30);
  received.length = 0;
  await sweepSiem(deps);
  expect(hitsOf(vendorId)).toHaveLength(0);
  harness.clock.advance(200 * 1000);
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual([late.id]);
  expect((await rowOf(body.id)).cursorAt?.getTime()).toBeGreaterThanOrEqual(before(30).getTime());
});

test("batches follow siem.batchSize and the cursor carries over between them", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body } = await createDestination(routes, owner());
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  await routes.request(owner(), "GET", "/v1/siem/destinations");
  await harness.db
    .insert((await import("@marquekey/db/settings")).vendorSettings)
    .values({ vendorId, key: "siem.batchSize", value: 10 });
  const sent = [];
  for (let index = 0; index < 25; index++) {
    sent.push(await emit(contextOf(vendorId, productId), 2000 - index));
  }
  await sweepSiem(deps);
  expect(hitsOf(vendorId).map((hit) => Number(hit.headers["marquekey-events"]))).toEqual([10, 10, 5]);
  expect(idsReceived(vendorId)).toEqual(sent.map((event) => event.id));
  expect((await rowOf(body.id)).cursorEventId).toBe(sent[24]?.id ?? "");
});

test("without the license nothing is sent, the cursor stays and the routes answer 403 until it is back", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body } = await createDestination(routes, owner());
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  const event = await emit(contextOf(vendorId, productId), 600);
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  try {
    const locked: Deps = { ...deps, marquekeyPublicKeys: [issuer.publicKey] };
    await sweepSiem(locked);
    expect(hitsOf(vendorId)).toHaveLength(0);
    expect(await rowOf(body.id)).toMatchObject({ cursorEventId: "", status: "active", lockedUntil: null });
    const app = await harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, locked);
    expect((await app.request(owner(), "GET", "/v1/siem/destinations")).status).toBe(200);
    expect((await app.request(owner(), "GET", `/v1/siem/destinations/${body.id}`)).status).toBe(200);
    for (const [method, path] of [
      ["POST", `/v1/siem/destinations/${body.id}/pause`],
      ["POST", "/v1/siem/destinations"],
    ] as const) {
      const response = await app.request(owner(), method, path, method === "POST" ? {} : undefined);
      expect(response.status, path).toBe(403);
      expect(response.json).toMatchObject({ code: "feature_not_licensed", capability: "events.siem" });
    }
  } finally {
    await issuer.close();
  }
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual([event.id]);
});

test("events of a reseller reach the vendor only when the reseller allows full access", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  await createDestination(routes, owner());
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  const resellerId = fixtureId(random, "rsl_");
  const ctx = contextOf(vendorId, productId, "live", resellerId);
  await makeReseller(ctx, { vendorAccess: "aggregate" });
  const own = await emit(contextOf(vendorId, productId), 900);
  const hidden = await emit(ctx, 800);
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual([own.id]);
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  const { resellers } = await import("@marquekey/db/resellers");
  await harness.db.update(resellers).set({ vendorAccess: "full" }).where(eq(resellers.id, resellerId));
  received.length = 0;
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual([own.id, hidden.id]);
  const reseller = owner({ resellerId, mode: "live" });
  expect((await routes.request(reseller, "GET", "/v1/siem/destinations")).status).toBe(403);
});

test("pause, resume, test and delete; a paused destination is skipped and its secret survives an edit", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body } = await createDestination(routes, owner(), {
    config: { url: `https://${HOST}/ingest`, headerName: "X-Key" },
    secrets: { headerValue: "first-secret" },
  });
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  const tested = await routes.request(owner(), "POST", `/v1/siem/destinations/${body.id}/test`);
  expect(tested.json).toMatchObject({ ok: true, status: 200, error: null });
  expect(hitsOf(vendorId)[0]?.headers["x-key"]).toBe("first-secret");
  expect(JSON.parse(hitsOf(vendorId)[0]?.body ?? "[]")[0]).toMatchObject({ type: "siem.test" });
  status = 500;
  expect((await routes.request(owner(), "POST", `/v1/siem/destinations/${body.id}/test`)).json).toMatchObject({
    ok: false,
    error: "http_500",
  });
  status = 200;
  expect((await routes.request(owner(), "POST", `/v1/siem/destinations/${body.id}/pause`)).json).toMatchObject({
    status: "paused",
  });
  const event = await emit(contextOf(vendorId, productId), 600);
  received.length = 0;
  await sweepSiem(deps);
  expect(hitsOf(vendorId)).toHaveLength(0);
  const edited = await routes.request(owner(), "PATCH", `/v1/siem/destinations/${body.id}`, { name: "Renamed" });
  expect(edited.json).toMatchObject({ name: "Renamed", status: "paused" });
  await routes.request(owner(), "POST", `/v1/siem/destinations/${body.id}/resume`);
  await sweepSiem(deps);
  expect(idsReceived(vendorId)).toEqual([event.id]);
  expect(hitsOf(vendorId)[0]?.headers["x-key"]).toBe("first-secret");
  const rotated = await routes.request(owner(), "PATCH", `/v1/siem/destinations/${body.id}`, {
    secrets: { headerValue: "second-secret" },
  });
  expect(rotated.status).toBe(200);
  expect(rotated.text).not.toContain("second-secret");
  received.length = 0;
  await routes.request(owner(), "POST", `/v1/siem/destinations/${body.id}/test`);
  expect(hitsOf(vendorId)[0]?.headers["x-key"]).toBe("second-secret");
  expect((await routes.request(owner(), "DELETE", `/v1/siem/destinations/${body.id}`)).status).toBe(200);
  expect((await routes.request(owner(), "GET", `/v1/siem/destinations/${body.id}`)).status).toBe(404);
});

test("moving a destination needs its secrets again, and the stored ones never reach the new address", async () => {
  const { owner } = tenant();
  const { routes } = fakeDeps();
  const admin = owner({ role: "admin" });
  const { response, body } = await createDestination(routes, owner(), {
    provider: "splunk",
    config: { endpoint: `https://${HOST}/real-splunk` },
    secrets: { token: "splunk-hec-token-owner-only" },
  });
  expect(response.status).toBe(201);
  const moved = await routes.request(admin, "PATCH", `/v1/siem/destinations/${body.id}`, {
    config: { endpoint: `https://${HOST}/attacker-collector` },
  });
  expect([moved.status, moved.json]).toMatchObject([
    422,
    { code: "siem_destination_invalid", message: expect.stringContaining("secrets") },
  ]);
  expect((await rowOf(body.id)).config).toEqual({ endpoint: `https://${HOST}/real-splunk` });
  const renamed = await routes.request(admin, "PATCH", `/v1/siem/destinations/${body.id}`, {
    name: "Renamed",
    config: { endpoint: `https://${HOST}/real-splunk` },
  });
  expect(renamed.status).toBe(200);
  const withSecrets = await routes.request(admin, "PATCH", `/v1/siem/destinations/${body.id}`, {
    config: { endpoint: `https://${HOST}/new-splunk` },
    secrets: { token: "splunk-hec-token-new" },
  });
  expect(withSecrets.status).toBe(200);
  received.length = 0;
  expect((await routes.request(admin, "POST", `/v1/siem/destinations/${body.id}/test`)).status).toBe(200);
  expect(received.map((hit) => hit.headers.authorization)).toEqual(["Splunk splunk-hec-token-new"]);
});

test("the destination of another vendor is invisible and the limit of destinations is enforced", async () => {
  const mine = tenant();
  const theirs = tenant();
  const { routes } = fakeDeps();
  const { body } = await createDestination(routes, mine.owner());
  await newProduct(theirs.owner());
  for (const [method, path] of [
    ["GET", `/v1/siem/destinations/${body.id}`],
    ["POST", `/v1/siem/destinations/${body.id}/pause`],
    ["POST", `/v1/siem/destinations/${body.id}/test`],
    ["DELETE", `/v1/siem/destinations/${body.id}`],
  ] as const) {
    expect((await routes.request(theirs.owner(), method, path)).status, path).toBe(404);
  }
  expect((await routes.request(theirs.owner(), "GET", "/v1/siem/destinations")).json).toMatchObject({ data: [] });
  const vendorSettings = (await import("@marquekey/db/settings")).vendorSettings;
  await harness.db.insert(vendorSettings).values({ vendorId: mine.vendorId, key: "siem.maxDestinations", value: 1 });
  const second = await createDestination(routes, mine.owner());
  expect(second.response.status).toBe(409);
  expect(second.response.json).toMatchObject({ code: "siem_destination_limit_reached" });
});

test("an address that starts resolving to a private network is never connected", async () => {
  const { owner, vendorId } = tenant();
  const productId = await newProduct(owner());
  const { routes, deps } = fakeDeps();
  const { body } = await createDestination(routes, owner());
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: before(5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  await emit(contextOf(vendorId, productId), 600);
  resolved = ["10.0.0.9"];
  await sweepSiem(deps);
  expect(hitsOf(vendorId)).toHaveLength(0);
  expect(await rowOf(body.id)).toMatchObject({ lastError: "address_not_allowed", cursorEventId: "" });
  expect(instanceSettings).toBeDefined();
});

const DOCUMENT: SiemDocument = {
  id: "evt_1",
  type: "license.created",
  at: "2026-01-01T00:00:00.000Z",
  vendorId: "ven_1",
  productId: "prod_1",
  mode: "live",
  actorType: "system",
  actorId: null,
  licenseId: null,
  customerId: null,
  resellerId: null,
  requestId: null,
  data: { seats: 3 },
};

test("every provider renders the request its service expects", () => {
  const now = FIXED_NOW;
  const http = SIEM_PROVIDER_ADAPTERS.http.build(
    { url: "https://a.test/x", headerName: "X-Key" },
    { headerValue: "v", hmacSecret: "s" },
    [DOCUMENT],
    now,
  );
  const stamp = Math.floor(now.getTime() / 1000);
  expect(http.headers["marquekey-signature"]).toBe(
    `t=${stamp},v1=${createHmac("sha256", "s").update(`${stamp}.${http.body}`).digest("hex")}`,
  );
  expect(JSON.parse(http.body)).toEqual([DOCUMENT]);
  const splunk = SIEM_PROVIDER_ADAPTERS.splunk.build(
    { endpoint: "https://s.test/", index: "main" },
    { token: "t" },
    [DOCUMENT],
    now,
  );
  expect(splunk.url.href).toBe("https://s.test/services/collector/event");
  expect(splunk.headers.authorization).toBe("Splunk t");
  expect(JSON.parse(splunk.body)).toMatchObject({ time: 1767225600, index: "main", event: { id: "evt_1" } });
  const datadog = SIEM_PROVIDER_ADAPTERS.datadog.build({ site: "datadoghq.eu" }, { apiKey: "k" }, [DOCUMENT], now);
  expect(datadog.url.href).toBe("https://http-intake.logs.datadoghq.eu/api/v2/logs");
  expect(datadog.headers["dd-api-key"]).toBe("k");
  const elastic = SIEM_PROVIDER_ADAPTERS.elasticsearch.build(
    { endpoint: "https://e.test:9200", index: "logs-%Y.%m.%d", username: "u" },
    { password: "p" },
    [DOCUMENT],
    now,
  );
  expect(elastic.url.href).toBe("https://e.test:9200/_bulk");
  expect(elastic.body.split("\n")[0]).toBe('{"index":{"_index":"logs-2026.01.01","_id":"evt_1"}}');
  expect(elastic.headers.authorization).toBe(`Basic ${Buffer.from("u:p").toString("base64")}`);
  expect(SIEM_PROVIDER_ADAPTERS.elasticsearch.rejects?.('{"took":3,"errors":true,"items":[]}')).toBe(true);
  expect(SIEM_PROVIDER_ADAPTERS.elasticsearch.rejects?.('{"took":3,"errors":false,"items":[]}')).toBe(false);
  const loki = SIEM_PROVIDER_ADAPTERS.loki.build(
    { endpoint: "https://l.test", tenantId: "t1" },
    { token: "b" },
    [DOCUMENT],
    now,
  );
  expect(loki.url.href).toBe("https://l.test/loki/api/v1/push");
  expect(loki.headers["x-scope-orgid"]).toBe("t1");
  expect(JSON.parse(loki.body).streams[0].values[0][0]).toBe("1767225600000000000");
  const better = SIEM_PROVIDER_ADAPTERS.betterstack.build(
    { ingestingHost: "s1.betterstackdata.com" },
    { sourceToken: "bt" },
    [DOCUMENT],
    now,
  );
  expect(better.url.href).toBe("https://s1.betterstackdata.com/");
  expect(better.headers.authorization).toBe("Bearer bt");
  expect(JSON.parse(better.body)[0]).toMatchObject({ dt: DOCUMENT.at, message: "license.created" });
});
