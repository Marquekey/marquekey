import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer as createHttpsServer } from "node:https";
import { siemDestinations } from "@marquekey/db/enterprise/siem";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { addSeconds } from "@marquekey/platform/time";
import { count, eq } from "drizzle-orm";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { createTestCa } from "../infra/outbound-http.test-ca.ts";
import { createOutboundHttp, isPrivateAddress, isPublicAddress } from "../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { sweepSiem } from "./siem/siem.deliver.ts";
import { endCustomer, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_siem");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
const random = seededRandom("unlicensed-siem");
const HOST = "siem.unl.test";
const ca = await createTestCa();
const material = await ca.issue(HOST);
const received: string[] = [];
const server = createHttpsServer(material, (request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    received.push(Buffer.concat(chunks).toString("utf8"));
    response.statusCode = 200;
    response.end("ok");
  });
});
let port = 0;
let counter = 0;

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

afterEach(async () => {
  received.length = 0;
  await lab.reset();
});

function siemDeps(): Partial<Deps> {
  return {
    outbound: createOutboundHttp({
      resolve: async () => ["93.184.216.34"],
      isAllowed: (address, allowPrivate) => isPublicAddress(address) || (allowPrivate && isPrivateAddress(address)),
      connectTo: () => ({ host: "127.0.0.1", port }),
      plainHttpAllowlist: new Set(),
      ca: ca.certificate,
      limits: async () => ({ timeoutMs: 3000, maxBytes: 4096, maxRedirects: 0 }),
    }),
  };
}

async function world() {
  const vendorId = fixtureId(random, "ven_");
  const owner: TestPrincipal = { vendorId, mode: "test", resellerId: null };
  const product = await harness.request(owner, "POST", "/v1/products", { slug: `siem-unl-${counter++}`, name: "SIEM" });
  const productId = (product.json as { id: string }).id;
  const unlocked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, {
    ...harness.deps,
    ...siemDeps(),
  });
  const created = await unlocked.request(owner, "POST", "/v1/siem/destinations", {
    name: "Sink",
    provider: "http",
    config: { url: `https://${HOST}/ingest` },
    secrets: {},
  });
  expect(created.status, created.text).toBe(201);
  const destinationId = (created.json as { id: string }).id;
  await harness.db
    .update(siemDestinations)
    .set({ cursorAt: addSeconds(FIXED_NOW, -5000), cursorEventId: "" })
    .where(eq(siemDestinations.vendorId, vendorId));
  const ctx = createFixtureContext(harness.sql, {
    seed: `unl-siem:${counter++}`,
    tenant: { vendorId, productId, mode: "live", resellerId: null },
  });
  const emit = (seconds: number) =>
    makeEvent(ctx, { at: addSeconds(FIXED_NOW, -seconds), action: "license.created", data: { fixture: true } });
  const sent = () =>
    received
      .flatMap((body) => JSON.parse(body) as { id: string; vendorId: string; data: { fixture?: boolean } }[])
      .filter((document) => document.vendorId === vendorId && document.data.fixture)
      .map((document) => document.id);
  const destinations = async () =>
    (await harness.db.select({ n: count() }).from(siemDestinations).where(eq(siemDestinations.vendorId, vendorId)))[0]
      ?.n;
  return { vendorId, owner, destinationId, emit, sent, destinations, unlocked };
}

test("deliveries are paused without events.siem, the cursor is kept and delivery resumes from it when the license returns", async () => {
  const { destinationId, emit, sent } = await world();
  const first = await emit(900);
  const locked = await lab.lock(siemDeps());
  await sweepSiem(locked.deps);
  expect(sent()).toEqual([]);
  const [paused] = await harness.db.select().from(siemDestinations).where(eq(siemDestinations.id, destinationId));
  expect(paused).toMatchObject({ cursorEventId: "", status: "active", lockedUntil: null });
  const second = await emit(800);
  await sweepSiem(locked.deps);
  expect(sent()).toEqual([]);
  await sweepSiem({ ...harness.deps, ...siemDeps() });
  expect(sent()).toEqual([first.id, second.id]);
});

test("destinations are kept read only without events.siem: reading works and every write answers 403", async () => {
  const { owner, destinationId, destinations } = await world();
  const locked = await lab.lock(siemDeps());
  const before = await destinations();
  expect((await locked.app.request(owner, "GET", "/v1/siem/destinations")).status).toBe(200);
  const read = await locked.app.request(owner, "GET", `/v1/siem/destinations/${destinationId}`);
  expect(read.status).toBe(200);
  const writes: [string, string, unknown][] = [
    [
      "POST",
      "/v1/siem/destinations",
      { name: "More", provider: "http", config: { url: `https://${HOST}/x` }, secrets: {} },
    ],
    ["PATCH", `/v1/siem/destinations/${destinationId}`, { name: "Renamed" }],
    ["POST", `/v1/siem/destinations/${destinationId}/pause`, {}],
    ["POST", `/v1/siem/destinations/${destinationId}/resume`, {}],
    ["POST", `/v1/siem/destinations/${destinationId}/test`, {}],
    ["POST", `/v1/siem/destinations/${destinationId}/replay?from=${FIXED_NOW.toISOString()}`, {}],
    ["DELETE", `/v1/siem/destinations/${destinationId}`, undefined],
  ];
  for (const [method, path, body] of writes) {
    const response = await locked.app.request(owner, method, path, body);
    expect([method, path, response.status]).toEqual([method, path, 403]);
    expectNotLicensed(response, "events.siem");
  }
  expect(await destinations()).toBe(before);
});

test("an end customer instance keeps refreshing without events.siem", async () => {
  const setup = await fixtures.licensed();
  const customer = endCustomer(harness, setup);
  await customer.activate();
  const locked = await lab.lock();
  await customer.refresh(locked.app.request);
});
