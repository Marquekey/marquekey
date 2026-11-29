import { afterAll, expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { authPolicies } from "@marquekey/db/auth-policies";
import { productRoleGrants } from "@marquekey/db/enterprise/roles";
import { events } from "@marquekey/db/events";
import { licenseOverrides } from "@marquekey/db/licenses";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { newId } from "@marquekey/platform/ids";
import { and, eq, gte } from "drizzle-orm";
import { authenticateApiKey } from "../api-keys/api-keys.service.ts";
import { DEFAULT_COLORS } from "../brand/brand.palette.ts";
import { listCapabilities } from "../capabilities/capabilities.service.ts";
import { visibleEvents } from "../events/events.service.ts";
import { listLicenses } from "../licenses/licenses.service.ts";
import { withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { vendorAccessOf } from "../members/members.service.ts";
import { emissionReport } from "../reports/reports.emission.ts";
import { resolveCookieSession } from "../sessions/sessions.better-auth.ts";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { currentPrincipal, requireCredential } from "./authz.ts";
import type { App } from "./context.ts";
import { defineRoute, json, problemResponses } from "./http.ts";
import { afterPosition, orderOf, pageWindow } from "./pagination.ts";
import { ROUTE_MODULES } from "./routes.registry.ts";
import { countingDb } from "./testing/query-count.ts";
import { type PreparedPrincipal, type TestPrincipal, testWithoutRowLevelSecurity, useHarness } from "./testing.ts";

const harness = useHarness("perf");
const random = seededRandom("perf");
const counting = () => countingDb(harness.config.DATABASE_URL);
const open: ReturnType<typeof countingDb>[] = [];
const counted = () => {
  const made = counting();
  open.push(made);
  return made;
};

afterAll(async () => {
  await Promise.allSettled(open.map((made) => made.close()));
});

test("pagination keeps one stable order over timestamps that differ below the millisecond", async () => {
  const vendorId = fixtureId(random, "ven_");
  const owner = { vendorId, mode: "test" as const, resellerId: null };
  const created = await harness.request(owner, "POST", "/v1/products", { slug: "perf-events", name: "Perf" });
  const productId = (created.json as { id: string }).id;
  const ids: string[] = [];
  for (let index = 0; index < 7; index += 1) {
    const id = fixtureId(random, "evt_");
    await harness.sql`
      insert into events (id, vendor_id, product_id, mode, at, actor_type, action)
      values (${id}, ${vendorId}, ${productId}, 'test',
        '2026-01-01T00:00:00.000Z'::timestamptz + ${index * 137} * interval '1 microsecond', 'system', 'license.created')`;
    ids.push(id);
  }
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
    const response = await harness.request(owner, "GET", `/v1/events?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
    const body = response.json as { data: { id: string; action: string }[]; nextCursor: string | null };
    seen.push(...body.data.filter((item) => item.action === "license.created").map((item) => item.id));
    cursor = body.nextCursor;
    if (!cursor) {
      break;
    }
  }
  expect(new Set(seen).size).toBe(seen.length);
  expect([...seen].sort()).toEqual([...ids].sort());
});

test("the page of a date list reads its own index instead of sorting every row of the vendor", async () => {
  const vendorId = fixtureId(random, "ven_");
  const owner = { vendorId, mode: "test" as const, resellerId: null };
  await harness.request(owner, "GET", "/v1/events");
  const window = await pageWindow(harness.db, { limit: 50 }, "evt_");
  const order = { sort: events.at, id: events.id, direction: "desc" as const };
  const withCursor = {
    ...window,
    after: { key: "2026-01-01T00:00:00.000Z", id: "evt_00000000000000000000000000" },
  };
  for (const position of [window, withCursor]) {
    const query = harness.db
      .select()
      .from(events)
      .where(and(eq(events.vendorId, vendorId), afterPosition(position, order)))
      .orderBy(...orderOf(order))
      .limit(51)
      .toSQL();
    await harness.sql.unsafe("set enable_seqscan = off");
    const plan = await harness.sql.unsafe(`explain ${query.sql}`, query.params as never[]);
    await harness.sql.unsafe("reset enable_seqscan");
    const text = plan.map((row) => String(row["QUERY PLAN"])).join("\n");
    expect(text).toContain("Index Scan Backward");
    expect(text).not.toContain("Sort");
    expect(text).not.toContain("Seq Scan");
  }
});

test("the event page of a reseller reads its own partial index instead of every event of the vendor", async () => {
  const vendorId = fixtureId(random, "ven_");
  const reseller = {
    vendorId,
    mode: "test" as const,
    resellerId: "rsl_00000000000000000000000000",
    apiKey: null,
    productIds: null,
  };
  const order = { sort: events.at, id: events.id, direction: "desc" as const };
  const window = await pageWindow(harness.db, { limit: 50 }, "evt_");
  const query = harness.db
    .select()
    .from(events)
    .where(
      and(visibleEvents(reseller), gte(events.at, new Date("2025-01-01T00:00:00.000Z")), afterPosition(window, order)),
    )
    .orderBy(...orderOf(order))
    .limit(51)
    .toSQL();
  await harness.sql.unsafe("set enable_seqscan = off");
  const plan = await harness.sql.unsafe(`explain ${query.sql}`, query.params as never[]);
  await harness.sql.unsafe("reset enable_seqscan");
  const text = plan.map((row) => String(row["QUERY PLAN"])).join("\n");
  expect(text).toMatch(/Index Scan Backward using events_\w*reseller\w*/);
  expect(text).not.toContain("Sort");
});

test("listLicenses makes the same queries for 5 licenses as for 40", async () => {
  const setup = await withLicense(harness, { customerName: "Perf Customer" });
  const customer = await makeCustomer(setup.ctx, { name: "Perf Buyer" });
  const principal = { ...setup.scope, resellerId: null };
  const { vendorId, productId, mode } = setup.scope;
  const probe = counted();
  const deps = { ...harness.deps, db: probe.db };
  const asPrincipal = {
    vendorId,
    mode,
    resellerId: null,
    credentialKind: "cookie" as const,
    userId: "usr_perf",
    role: "owner" as const,
    breakGlass: null,
    apiKey: null,
    session: null,
    productIds: null,
    grants: null,
  };
  expect(principal.vendorId).toBe(vendorId);
  async function ensure(total: number) {
    const [{ count }] =
      (await harness.sql`select count(*)::int as count from licenses where vendor_id = ${vendorId}`) as [
        { count: number },
      ];
    for (let index = count; index < total; index += 1) {
      const license = await makeLicense(setup.ctx, { plan: setup.plan, customer });
      await harness.db
        .insert(licenseOverrides)
        .values({ vendorId, productId, mode, licenseId: license.id, maxActivations: 3 })
        .onConflictDoNothing();
    }
  }
  await ensure(5);
  const small = await probe.queriesOf(() => listLicenses(deps, asPrincipal, { limit: 50 }));
  await ensure(40);
  const large = await probe.queriesOf(() => listLicenses(deps, asPrincipal, { limit: 50 }));
  expect(small.result.data.length).toBe(5);
  expect(large.result.data.length).toBe(40);
  expect(large.queries).toBe(small.queries);
});

test("listCapabilities reads one setting and the license at most twice and keeps its answer", async () => {
  const probe = counted();
  const licensed = { ...harness.deps, marquekeyPublicKeys: ["unused"] };
  const { result, queries } = await probe.queriesOf(() => listCapabilities({ ...licensed, db: probe.db }, null));
  expect(queries).toBeLessThanOrEqual(3);
  expect(result.state).toBe("unlicensed");
  expect(result.items.every((item) => item.status === "locked")).toBe(true);
  const poc = await listCapabilities(harness.deps, null);
  expect(poc.state).toBe("poc");
  expect(poc.items.every((item) => item.status === "enabled" && item.limit === null)).toBe(true);
});

test("a dashboard session is authorized with two queries and an API key with two", async () => {
  const vendorId = fixtureId(random, "ven_");
  const cookie = await harness.credentialHeaders({ vendorId, mode: "test", resellerId: null, role: "admin" });
  const probe = counted();
  const deps = { ...harness.deps, db: probe.db };
  const viaCookie = await probe.queriesOf(async () => {
    const session = await resolveCookieSession(deps, new Headers(cookie));
    expect(session).not.toBeNull();
    return vendorAccessOf(deps, session as NonNullable<typeof session>);
  });
  expect(viaCookie.result.vendorId).toBe(vendorId);
  expect(viaCookie.queries).toBeLessThanOrEqual(2);
  const key = await harness.credentialHeaders({
    vendorId,
    mode: "test",
    resellerId: null,
    role: "admin",
    credential: "api_key",
  });
  const token = (key.authorization ?? "").replace("Bearer ", "");
  await authenticateApiKey(deps, token);
  const viaKey = await probe.queriesOf(() => authenticateApiKey(deps, token));
  expect(viaKey.result.vendorId).toBe(vendorId);
  expect(viaKey.queries).toBeLessThanOrEqual(2);
});

const whoAmI = defineRoute({
  method: "get",
  path: "/v1/perf-whoami",
  operationId: "perfWhoami.get",
  policy: requireCredential,
  responses: { 200: json(z.object({ vendorId: z.string() })), ...problemResponses },
});

const whoAmIModule = {
  file: "perf-whoami/perf-whoami.routes.ts",
  registerRoutes: (app: App) => {
    app.openapi(whoAmI, (c) => c.json({ vendorId: currentPrincipal(c).vendorId }, 200));
  },
};

testWithoutRowLevelSecurity(
  "a session is authorized with four queries for an owner, a member with product grants and a reseller",
  async () => {
    const vendorId = fixtureId(random, "ven_");
    const owner: TestPrincipal = { vendorId, mode: "test", resellerId: null };
    const created = await harness.request(owner, "POST", "/v1/products", { slug: "perf-authz", name: "Perf" });
    const productId = (created.json as { id: string }).id;
    await harness.db
      .insert(authPolicies)
      .values({ vendorId, sessionMaxAgeHours: 720, sessionIdleMinutes: 600, ssoRequired: false });
    const member: TestPrincipal = { vendorId, mode: "test", resellerId: null, role: "none" };
    const reseller: TestPrincipal = { vendorId, mode: "test", resellerId: fixtureId(random, "rsl_") };
    const prepared = new Map<TestPrincipal, PreparedPrincipal>();
    for (const principal of [owner, member, reseller]) {
      prepared.set(principal, await harness.preparePrincipal(principal));
    }
    const memberId = prepared.get(member)?.userId ?? "";
    await harness.db.insert(productRoleGrants).values({
      id: newId("prg_", harness.clock.now()),
      vendorId,
      productId,
      subjectKind: "user",
      subjectId: memberId,
      role: "viewer",
      createdBy: memberId,
    });
    const probe = countingDb(harness.config.DATABASE_URL, (_query, params) =>
      params.some((param) => String(param).startsWith("requestLogs.")),
    );
    open.push(probe);
    const client = harness.withRoutes(
      [...ROUTE_MODULES, whoAmIModule],
      { ...AUTHZ_MATRIX, "perfWhoami.get": { permission: "events:read", scope: "events:read", reseller: true } },
      { ...harness.apiDeps, db: probe.db },
      prepared,
    );
    for (const principal of [owner, member, reseller]) {
      await client.request(principal, "GET", "/v1/perf-whoami");
      const { result, queries } = await probe.queriesOf(() => client.request(principal, "GET", "/v1/perf-whoami"));
      expect([principal.role ?? principal.resellerId, result.status, queries]).toEqual([
        principal.role ?? principal.resellerId,
        200,
        4,
      ]);
    }
  },
);

test("the brand lists make the same queries for 2 brands as for 20", async () => {
  const setup = await withLicense(harness, { customerName: "Brand Customer" });
  const { owner } = setup;
  const probe = counted();
  const client = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, { ...harness.apiDeps, db: probe.db });
  const schema = await harness.request(owner, "POST", "/v1/distribution/schemas", {
    productId: setup.scope.productId,
    schema: { type: "object", properties: { title: { type: "string" } } },
  });
  expect(schema.status).toBe(201);
  const addBrands = async (count: number) => {
    for (let index = 0; index < count; index += 1) {
      const name = `Brand ${fixtureId(random, "brd_")}`;
      expect((await harness.request(owner, "POST", "/v1/brands", { name, colors: DEFAULT_COLORS })).status).toBe(201);
      const distribution = await harness.request(owner, "POST", "/v1/distribution/brands", {
        productId: setup.scope.productId,
        name,
        brand: { title: name },
      });
      expect(distribution.status).toBe(201);
    }
  };
  const countOf = async (path: string) => {
    await client.request(owner, "GET", path);
    const { result, queries } = await probe.queriesOf(() => client.request(owner, "GET", path));
    expect(result.status).toBe(200);
    return { items: (result.json as { data: unknown[] }).data.length, queries };
  };
  await addBrands(1);
  const small = [await countOf("/v1/brands"), await countOf("/v1/distribution/brands")];
  await addBrands(18);
  const large = [await countOf("/v1/brands"), await countOf("/v1/distribution/brands")];
  expect(large.map((side) => side.items)).toEqual(small.map((side) => side.items + 18));
  expect(large.map((side) => side.queries)).toEqual(small.map((side) => side.queries));
});

test("the emission report reads daily peaks, so its rows follow activations and days, not reports", async () => {
  const setup = await withLicense(harness, { customerName: "Emission Customer" });
  const { vendorId, mode } = setup.scope;
  const activation = await makeActivation(setup.ctx, { license: setup.license, instanceJkt: setup.jkt });
  const day = new Date("2026-01-10T00:00:00.000Z");
  for (let index = 0; index < 60; index += 1) {
    await makeUsageReport(setup.ctx, {
      activationId: activation.id,
      reportedAt: new Date(day.getTime() + index * 60_000),
      receivedAt: new Date(day.getTime() + index * 60_000),
      usage: { seats: index % 7 },
    });
  }
  const principal = {
    vendorId,
    mode,
    resellerId: null,
    credentialKind: "cookie" as const,
    userId: "usr_perf",
    role: "owner" as const,
    breakGlass: null,
    apiKey: null,
    session: null,
    productIds: null,
    grants: null,
  };
  const report = await emissionReport(harness.deps, principal, { period: "2026-01" }, "read");
  expect(report.maxUsageObserved).toEqual([{ productId: setup.scope.productId, limit: "seats", maxObserved: 6 }]);
  const [{ rows }] =
    (await harness.sql`select count(*)::int as rows from usage_daily_peaks where vendor_id = ${vendorId}`) as [
      { rows: number },
    ];
  expect(rows).toBe(1);
});
