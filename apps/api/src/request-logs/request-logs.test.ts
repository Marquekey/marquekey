import { expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import { z } from "@hono/zod-openapi";
import { productRoleGrants, roleDefinitions } from "@marquekey/db/enterprise/roles";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { requestLogs } from "@marquekey/db/request-logs";
import { resellers } from "@marquekey/db/resellers";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { pgFailure } from "@marquekey/db/testing/pg-errors";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { tenantUserId } from "@marquekey/db/testing/users.factory";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { eq, sql } from "drizzle-orm";
import { API_KEY_SCOPES } from "../api-keys/api-keys.catalog.ts";
import { createApp } from "../app.ts";
import { enqueueTemplatedEmail } from "../emails/emails.queue.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, instanceBody, json, problemResponses } from "../infra/http.ts";
import { createOutboundHttp, outboundLimits, publicOutboundNetwork } from "../infra/outbound-http.ts";
import { REDACTED, type RequestLogEntry, redactFields } from "../infra/request-logs.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { serveHttp } from "../infra/runtime/server.ts";
import { FakeStripe, fakeAccountIdOf } from "../infra/testing/stripe.fake.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import { purges } from "./request-logs.purge.ts";
import { maintainRequestLogs, requestLogSink, storeRequestLog } from "./request-logs.service.ts";

const random = seededRandom("request-logs-store");

const rotate = defineRoute({
  method: "post",
  path: "/v1/gadgets/rotate",
  operationId: "gadgets.rotate",
  policy: requireCredential,
  secrets: ["password", "secret"],
  request: body(z.strictObject({ name: z.string(), password: z.string() })),
  responses: { 200: json(z.object({ name: z.string(), secret: z.string() })), ...problemResponses },
});

const bearer = defineRoute({
  method: "post",
  path: "/v1/instance/gadgets/refresh",
  operationId: "instanceGadgets.refresh",
  policy: requireCredential,
  request: instanceBody(z.object({ request: z.string(), claim: z.string(), lkh: z.string(), note: z.string() })),
  responses: { 200: json(z.object({ note: z.string(), claim: z.string() })), ...problemResponses },
});

const show = defineRoute({
  method: "get",
  path: "/v1/gadgets/{id}",
  operationId: "gadgets.get",
  policy: requireCredential,
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: json(z.object({ id: z.string(), productId: z.string() })), ...problemResponses },
});

const routes = {
  file: "gadgets/gadgets.routes.ts",
  registerRoutes: (app: App) => {
    app.openapi(rotate, (c) => c.json({ name: c.req.valid("json").name, secret: "mk_whsec_stored-secret" }, 200));
    app.openapi(bearer, (c) => c.json({ note: "ok", claim: "claim-in-response" }, 200));
    app.openapi(show, (c) => c.json({ id: "gadget", productId: c.req.valid("param").id }, 200));
  },
};

const harness = useHarness("request_logs_store", [...ROUTE_MODULES, routes]);
const client = () =>
  harness.withRoutes([...ROUTE_MODULES, routes], {
    ...AUTHZ_MATRIX,
    "gadgets.rotate": { permission: "settings:manage" },
    "instanceGadgets.refresh": { permission: "settings:manage" },
    "gadgets.get": { permission: "settings:manage" },
  });

async function vendor(role: TestPrincipal["role"] = "owner", mode: "test" | "live" = "test"): Promise<TestPrincipal> {
  const principal: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode, resellerId: null, role };
  await harness.request({ ...principal, mode: "test" }, "GET", "/v1/me");
  return principal;
}

function entry(who: TestPrincipal, overrides: Partial<RequestLogEntry> = {}): RequestLogEntry {
  return {
    requestId: fixtureId(random, "req_"),
    vendorId: who.vendorId,
    resellerId: null,
    licenseId: null,
    productId: null,
    instanceJkt: null,
    mode: "test",
    at: harness.clock.now(),
    method: "GET",
    route: "/v1/licenses",
    path: "/v1/licenses",
    status: 200,
    code: null,
    durationMs: 5,
    operationId: "apiKeys.list",
    credentialKind: "cookie",
    credentialId: null,
    headers: {},
    requestBody: null,
    responseBody: null,
    ...overrides,
  };
}

const store = (logged: RequestLogEntry) => requestLogSink(harness.db as never)(logged);
const rowsOf = (vendorId: string) => harness.db.select().from(requestLogs).where(eq(requestLogs.vendorId, vendorId));

test("a logged request lands in request_logs with every secret redacted, headers and bodies", async () => {
  const who = await vendor();
  harness.requestLogs.length = 0;
  const response = await client().request(
    who,
    "POST",
    "/v1/gadgets/rotate",
    { name: "n", password: "hunter2-password" },
    { headers: { "idempotency-key": "idem-key-qq1", "user-agent": "tests" } },
  );
  expect(response.status).toBe(200);
  for (const logged of harness.requestLogs) {
    await store(logged);
  }
  const rows = await rowsOf(who.vendorId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    mode: "test",
    method: "POST",
    route: "/v1/gadgets/rotate",
    status: 200,
    credentialKind: "cookie",
    requestBodyRedacted: { name: "n", password: REDACTED },
    responseBodyRedacted: { name: "n", secret: REDACTED },
  });
  expect(rows[0]?.requestId).toStartWith("req_");
  const text = JSON.stringify(rows);
  expect(rows[0]?.requestHeaders).toEqual({
    "idempotency-key": "idem-key-qq1",
    "marquekey-mode": "test",
    "user-agent": "tests",
  });
  for (const leaked of ["hunter2-password", "stored-secret"]) {
    expect(text).not.toContain(leaked);
  }
});

test("the request, claim and lkh fields of instance requests never reach the table", async () => {
  const who = await vendor();
  harness.requestLogs.length = 0;
  const response = await client().request(who, "POST", "/v1/instance/gadgets/refresh", {
    request: "eyJrZXF1ZXN0.jws.value",
    claim: "eyJjbGFpbQ.jws.value",
    lkh: "lkh-bearer-value",
    note: "visible",
  });
  expect(response.status).toBe(200);
  for (const logged of harness.requestLogs) {
    await store(logged);
  }
  const [row] = await rowsOf(who.vendorId);
  expect(row?.requestBodyRedacted).toEqual({ request: REDACTED, claim: REDACTED, lkh: REDACTED, note: "visible" });
  expect(row?.responseBodyRedacted).toEqual({ note: "ok", claim: REDACTED });
  const text = JSON.stringify(row);
  for (const leaked of ["eyJrZXF1ZXN0", "eyJjbGFpbQ", "lkh-bearer-value", "claim-in-response"]) {
    expect(text).not.toContain(leaked);
  }
});

test("no secret declared in x-secrets by any operation survives the redaction used for the table", () => {
  const app = createApp(harness.deps, [routes], AUTHZ_MATRIX);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } }) as unknown as {
    paths: Record<string, Record<string, { "x-secrets"?: string[] }>>;
  };
  const names = new Set(
    Object.values(doc.paths).flatMap((path) =>
      Object.values(path).flatMap((operation) => operation["x-secrets"] ?? []),
    ),
  );
  expect(names.size).toBeGreaterThan(0);
  const payload = { nested: [Object.fromEntries([...names].map((name) => [name, "sentinel-value"]))] };
  expect(JSON.stringify(redactFields(payload, names))).not.toContain("sentinel-value");
});

test("the table refuses a live row, and the sink never lets a failed outer transaction erase a log", async () => {
  const who = await vendor();
  const refused = await pgFailure(store(entry(who, { mode: "live" })));
  expect(refused?.constraint).toBe("request_logs_mode");
  const refusedKind = await pgFailure(store(entry(who, { credentialKind: "session" as never })));
  expect(refusedKind?.code).toBe("23514");
  await harness.db
    .transaction(async () => {
      await store(entry(who, { status: 500, code: "internal_error" }));
      throw new Error("rolled back");
    })
    .catch(() => undefined);
  expect(await rowsOf(who.vendorId)).toHaveLength(1);
  expect(await pgFailure(storeRequestLog(harness.db as never, entry(who, { mode: "live" })))).not.toBeNull();
});

test("the list is paginated newest first and filters by status, credential, license and request", async () => {
  const who = await vendor();
  const other = await vendor();
  const base = harness.clock.now();
  for (let index = 0; index < 5; index += 1) {
    await store(
      entry(who, {
        at: new Date(base.getTime() + index * 1000),
        status: index === 4 ? 404 : 200,
        credentialKind: index === 3 ? "cli" : "cookie",
        path: index === 2 ? "/v1/licenses/lic_target/revoke" : "/v1/licenses",
      }),
    );
  }
  await store(entry(other));
  const first = await harness.request(who, "GET", "/v1/dev/request-logs?limit=2");
  expect(first.status).toBe(200);
  const firstPage = first.json as { data: { id: string; status: number }[]; nextCursor: string };
  expect(firstPage.data.map((row) => row.status)).toEqual([404, 200]);
  const second = await harness.request(
    who,
    "GET",
    `/v1/dev/request-logs?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor)}`,
  );
  const secondPage = second.json as { data: { id: string }[]; nextCursor: string | null };
  expect(secondPage.data).toHaveLength(2);
  expect(secondPage.data.map((row) => row.id)).not.toContain(firstPage.data[0]?.id);
  const all = (await harness.request(who, "GET", "/v1/dev/request-logs?limit=100")).json as { data: unknown[] };
  expect(all.data).toHaveLength(5);
  const count = async (query: string) =>
    ((await harness.request(who, "GET", `/v1/dev/request-logs?${query}`)).json as { data: unknown[] }).data.length;
  expect(await count("statusClass=4xx")).toBe(1);
  expect(await count("status=200")).toBe(4);
  expect(await count("credentialKind=cli")).toBe(1);
  expect(await count("licenseId=lic_target")).toBe(1);
  expect(await count("route=%2Fv1%2Flicenses")).toBe(5);
  expect(await count("requestId=req_unknown")).toBe(0);
  expect(await count(`from=${new Date(base.getTime() + 3000).toISOString()}`)).toBe(2);
});

test("the list is for the test mode of a session or CLI, not for live and not for API keys", async () => {
  const who = await vendor();
  await store(entry(who));
  const live = await harness.request({ ...who, mode: "live" }, "GET", "/v1/dev/request-logs");
  expect(live.status).toBe(409);
  expect((live.json as { code: string }).code).toBe("test_mode_only");
  const key = await harness.request(
    { ...who, credential: "api_key", scopes: ["licenses:read"] },
    "GET",
    "/v1/dev/request-logs",
  );
  expect(key.status).toBe(403);
  for (const role of ["sales", "support", "viewer"] as const) {
    expect((await harness.request({ ...who, role }, "GET", "/v1/dev/request-logs")).status).toBe(200);
    expect((await harness.request({ ...who, role }, "GET", "/v1/dev/request-logs-retention")).status).toBe(200);
  }
  const developer = await harness.request({ ...who, role: "developer" }, "GET", "/v1/dev/request-logs");
  expect(developer.status).toBe(200);
});

test("a read of the list is not itself logged", async () => {
  const who = await vendor();
  harness.requestLogs.length = 0;
  await harness.request(who, "GET", "/v1/dev/request-logs");
  expect(harness.requestLogs).toEqual([]);
});

test("a vendor never reads another vendor's logs", async () => {
  const mine = await vendor();
  const theirs = await vendor();
  await store(entry(theirs, { path: "/v1/licenses/lic_theirs" }));
  const response = await harness.request(mine, "GET", "/v1/dev/request-logs");
  expect((response.json as { data: unknown[] }).data).toEqual([]);
});

test("ensure_day_partitions creates the days ahead and never detaches DEFAULT", async () => {
  const who = await vendor();
  const day = new Date(Date.UTC(2031, 5, 10, 12));
  await store(entry(who, { at: day }));
  const placed = async () =>
    (
      await harness.db.execute<{ partition: string }>(
        sql`select tableoid::regclass::text as partition from request_logs where vendor_id = ${who.vendorId}`,
      )
    ).map((row) => row.partition);
  expect(await placed()).toEqual(["request_logs_default"]);
  await harness.db.execute(sql`select ensure_day_partitions('request_logs', 2, ${day.toISOString()}::timestamptz)`);
  const children = async () =>
    (
      await harness.db.execute<{ name: string }>(
        sql`select c.relname::text as name from pg_inherits i join pg_class c on c.oid = i.inhrelid
      where i.inhparent = 'request_logs'::regclass and c.relname like 'request_logs_2031%' order by name`,
      )
    ).map((row) => row.name);
  expect(await children()).toEqual(["request_logs_20310611", "request_logs_20310612"]);
  expect(await placed()).toEqual(["request_logs_default"]);
  await harness.db.execute(sql`select ensure_day_partitions('request_logs', 2, ${day.toISOString()}::timestamptz)`);
  await store(entry(who, { at: addDays(day, 1) }));
  expect(await placed()).toEqual(["request_logs_20310611", "request_logs_default"]);
});

test("retention drops whole day partitions older than the setting and the default rows with them", async () => {
  const who = await vendor();
  const now = harness.clock.now();
  await harness.db.execute(
    sql`select ensure_day_partitions('request_logs', 0, ${addDays(now, -10).toISOString()}::timestamptz)`,
  );
  await harness.db.execute(
    sql`select ensure_day_partitions('request_logs', 0, ${addDays(now, -2).toISOString()}::timestamptz)`,
  );
  await store(entry(who, { at: addDays(now, -10) }));
  await store(entry(who, { at: addDays(now, -2) }));
  await store(entry(who, { at: addDays(now, -400) }));
  await store(entry(who, { at: now }));
  expect(await rowsOf(who.vendorId)).toHaveLength(4);
  const dropped = await maintainRequestLogs(harness.deps);
  expect(dropped).toBeGreaterThanOrEqual(1);
  const left = await rowsOf(who.vendorId);
  expect(left.map((row) => row.at.getTime()).sort()).toEqual([addDays(now, -2).getTime(), now.getTime()].sort());
  const partitions = await harness.db.execute<{ name: string }>(
    sql`select c.relname::text as name from pg_inherits i join pg_class c on c.oid = i.inhrelid
      where i.inhparent = 'request_logs'::regclass order by name`,
  );
  expect(partitions.some((row) => row.name.endsWith("_default"))).toBe(true);
  const ahead = partitions.filter((row) => /_\d{8}$/.test(row.name)).length;
  expect(ahead).toBeGreaterThanOrEqual(3);
});

test("the test data purge deletes the logs of one vendor and leaves the rest", async () => {
  const mine = await vendor();
  const theirs = await vendor();
  await store(entry(mine));
  await store(entry(mine));
  await store(entry(theirs));
  const purge = purges[0];
  if (!purge) {
    throw new Error("the request logs purge is not declared");
  }
  const removed = await harness.db.transaction((tx) =>
    purge.run(tx, { vendorId: mine.vendorId, productId: null, mode: "test", at: harness.clock.now() }, 100, {
      remember: () => {},
      recall: () => [],
    }),
  );
  expect(removed).toBe(2);
  expect(await rowsOf(mine.vendorId)).toHaveLength(0);
  expect(await rowsOf(theirs.vendorId)).toHaveLength(1);
});

const withRealSink = <T>(run: () => Promise<T>) => {
  const original = harness.deps.requestLog;
  harness.deps.requestLog = requestLogSink(harness.db as never);
  return run().finally(() => {
    harness.deps.requestLog = original;
  });
};

const listFor = async (who: TestPrincipal, query = "") =>
  (
    (await harness.request(who, "GET", `/v1/dev/request-logs${query}`)).json as {
      data: { id: string; route: string; requestId: string }[];
    }
  ).data;

test("a developer reads only the logs of routes their role can call, plus their own credential's", async () => {
  const owner = await vendor("owner");
  const developer: TestPrincipal = { ...owner, role: "developer" };
  await harness.request(developer, "GET", "/v1/me");
  await withRealSink(async () => {
    await harness.request(owner, "GET", "/v1/domains");
    await harness.request(owner, "GET", "/v1/api-keys");
    await harness.request(developer, "GET", "/v1/domains");
  });
  const routes = (await listFor(developer)).map((row) => row.route);
  expect(routes).toContain("/v1/api-keys");
  expect(routes.filter((route) => route === "/v1/domains")).toHaveLength(0);
  expect((await listFor(owner)).map((row) => row.route).filter((route) => route === "/v1/domains")).toHaveLength(2);
  const [hidden] = (await listFor(owner)).filter((row) => row.route === "/v1/domains");
  const detail = await harness.request(developer, "GET", `/v1/dev/request-logs/${hidden?.id}`);
  expect(detail.status).toBe(404);
  const ownerDetail = await harness.request(owner, "GET", `/v1/dev/request-logs/${hidden?.id}`);
  expect(ownerDetail.status).toBe(200);
  expect(ownerDetail.json).toHaveProperty("requestHeaders");
});

test("sales, support and viewer read only the logs of the routes their role can call", async () => {
  const owner = await vendor("owner");
  const sales: TestPrincipal = { ...owner, role: "sales" };
  const viewer: TestPrincipal = { ...owner, role: "viewer" };
  await withRealSink(async () => {
    await harness.request(owner, "GET", "/v1/licenses");
    await harness.request(owner, "GET", "/v1/webhooks");
    await harness.request(owner, "GET", "/v1/api-keys");
    await harness.request(owner, "POST", "/v1/customers", { name: "Logged customer" });
  });
  const salesRows = await listFor(sales);
  expect(salesRows.map((row) => row.route).sort()).toEqual(["/v1/customers", "/v1/licenses"]);
  expect((await listFor(viewer)).map((row) => row.route)).toEqual(["/v1/licenses"]);
  const [hidden] = (await listFor(owner)).filter((row) => row.route === "/v1/webhooks");
  expect((await harness.request(sales, "GET", `/v1/dev/request-logs/${hidden?.id}`)).status).toBe(404);
  const [shown] = salesRows.filter((row) => row.route === "/v1/licenses");
  expect((await harness.request(viewer, "GET", `/v1/dev/request-logs/${shown?.id}`)).status).toBe(200);
});

test("a request refused with 403 is logged once the principal is known, an anonymous one is not", async () => {
  const who = await vendor("viewer");
  const owner = await vendor("owner");
  await withRealSink(async () => {
    expect((await harness.request(who, "GET", "/v1/domains")).status).toBe(403);
    expect((await harness.request(null, "GET", "/v1/domains")).status).toBe(401);
  });
  const rows = await rowsOf(who.vendorId);
  expect(rows.map((row) => [row.status, row.operationId])).toEqual([[403, "domains.list"]]);
  expect(await rowsOf(owner.vendorId)).toHaveLength(0);
});

test("a body over the socket, chunked or with content-length, that no route reads never holds the answer when the log does not record it", async () => {
  const app = client().app;
  const server = serveHttp((incoming) => app.fetch(incoming), { port: 0, hostname: "127.0.0.1", trustedProxyHops: 0 });
  const sent = JSON.stringify({ name: "gadget" });
  try {
    for (const framing of [{}, { "content-length": String(Buffer.byteLength(sent)) }]) {
      const status = await new Promise<number>((resolve, reject) => {
        const outgoing = httpRequest(
          {
            host: "127.0.0.1",
            port: server.port,
            path: "/v1/gadgets/missing",
            method: "POST",
            headers: { "content-type": "application/json", ...framing },
            timeout: 5_000,
          },
          (response) => {
            response.resume();
            response.on("end", () => resolve(response.statusCode ?? 0));
          },
        );
        outgoing.on("timeout", () => outgoing.destroy(new Error("the server never answered")));
        outgoing.on("error", reject);
        outgoing.end(sent);
      });
      expect([framing, status]).toEqual([framing, 404]);
    }
  } finally {
    server.stop();
  }
});

test("the licenseId filter matches exact path segments", async () => {
  const who = await vendor();
  await store(entry(who, { path: "/v1/licenses/lic_AAA" }));
  await store(entry(who, { path: "/v1/licenses/lic_AAA/revoke" }));
  await store(entry(who, { path: "/v1/licenses/lic_AAAB" }));
  await store(entry(who, { path: "/v1/other/licenses/lic_AAA2" }));
  expect(await listFor(who, "?licenseId=lic_AAA")).toHaveLength(2);
});

test("the licenseId filter also finds the instance requests of that license, which name it only in the row", async () => {
  const who = await vendor();
  const instance = (licenseId: string) =>
    entry(who, {
      credentialKind: "instance",
      licenseId,
      operationId: null,
      method: "POST",
      route: "/v1/instance/activate",
      path: "/v1/instance/activate",
      status: 409,
      code: "instance_limit_reached",
    });
  const target = instance("lic_BBB");
  await store(target);
  await store(instance("lic_BBBC"));
  await store(entry(who, { path: "/v1/licenses/lic_BBB" }));
  const rows = await rowsOf(who.vendorId);
  expect(rows.map((row) => row.licenseId ?? "none").sort()).toEqual(["lic_BBB", "lic_BBBC", "none"]);
  const found = await listFor(who, "?licenseId=lic_BBB");
  expect(found.map((row) => row.route).sort()).toEqual(["/v1/instance/activate", "/v1/licenses"]);
  expect(found.find((row) => row.route === "/v1/instance/activate")?.requestId).toBe(target.requestId);
  const stranger = await vendor();
  expect(await listFor(stranger, "?licenseId=lic_BBB")).toEqual([]);
});

test("a logging failure never changes the response", async () => {
  const who = await vendor();
  const throwing = { ...harness.deps, requestLog: async () => Promise.reject(new Error("sink down")) };
  const viaSink = await harness
    .withRoutes([...ROUTE_MODULES, routes], undefined, throwing)
    .request(who, "GET", "/v1/api-keys");
  expect(viaSink.status).toBe(200);
  let armed = false;
  const db = new Proxy(harness.deps.db, {
    get(target, property, receiver) {
      if (armed && property === "select") {
        throw new Error("settings read down");
      }
      return Reflect.get(target, property, receiver);
    },
  });
  const arm = defineRoute({
    method: "get",
    path: "/v1/gadgets/arm",
    operationId: "gadgets.arm",
    policy: requireCredential,
    responses: { 200: json(z.object({ ok: z.boolean() })), ...problemResponses },
  });
  const armRoutes = {
    file: "gadgets/gadgets.arm.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(arm, (c) => {
        armed = true;
        return c.json({ ok: true }, 200);
      });
    },
  };
  const logged: unknown[] = [];
  const broken = { ...harness.deps, db, requestLog: async (logged_: unknown) => void logged.push(logged_) };
  const authz = { ...AUTHZ_MATRIX, "gadgets.arm": { permission: "settings:manage" } };
  const response = await harness
    .withRoutes([...ROUTE_MODULES, armRoutes], authz, broken as never)
    .request(who, "GET", "/v1/gadgets/arm");
  expect(response.status).toBe(200);
  expect(response.json).toEqual({ ok: true });
  expect(logged).toEqual([]);
});

test("a request id is returned, shared by the log and the events of the request", async () => {
  const owner = await vendor("owner");
  let requestId = "";
  await withRealSink(async () => {
    const response = await harness.request(owner, "PATCH", "/v1/settings", {
      changes: [{ name: "events.retentionDays", value: 400 }],
    });
    expect(response.status).toBe(200);
    requestId = response.headers.get("request-id") ?? "";
  });
  expect(requestId).toStartWith("req_");
  const [log] = await rowsOf(owner.vendorId);
  expect(log?.requestId).toBe(requestId);
  const linked = await harness.db.execute<{ action: string }>(
    sql`select action from events where vendor_id = ${owner.vendorId} and request_id = ${requestId}`,
  );
  expect(linked.length).toBeGreaterThan(0);
  expect((await listFor(owner, `?requestId=${requestId}`)).map((row) => row.requestId)).toEqual([requestId]);
});

const NOT_LOGGED =
  "no vendor principal is established by its policy (operator, public or user-only), so it is never logged";

const OFFLINE_REDACTED = "the signed request needs an instance key; activations.offline.test.ts checks its redaction";

const BULK_PREVIEW_ID =
  "the preview token is the id of a preview row; it only applies with a credential that already has licenses:manage on that vendor and mode";

const MULTIPART_SIZE_ONLY =
  "a multipart body is logged only as its size (loggedBody in infra/request-logs.ts), so no field reaches the log";

const DEV_ROUTE = "the /v1/dev/* routes are never written to the request logs (isLogged in infra/request-logs.ts)";

const SECRET_OPERATIONS_NOT_COVERED: Record<string, string> = {
  "simulator.create": DEV_ROUTE,
  "recoveryKey.set": NOT_LOGGED,
  "marquekeyLicense.activate": NOT_LOGGED,
  "storeAuth.verify": NOT_LOGGED,
  "marquekeyLicense.offlineRequest": NOT_LOGGED,
  "invitations.lookup": NOT_LOGGED,
  "store.lookupTrialRequest": NOT_LOGGED,
  "store.startTrial": NOT_LOGGED,
  "portal.createActivationLink": NOT_LOGGED,
  "store.createOrderActivationLink": NOT_LOGGED,
  "portal.offline": NOT_LOGGED,
  "portal.offlineBatch": NOT_LOGGED,
  "cliLogins.redeem": NOT_LOGGED,
  "invitations.accept": NOT_LOGGED,
  "platformTokens.create": NOT_LOGGED,
  "sessions.reauthenticate": NOT_LOGGED,
  "emailSettings.update": NOT_LOGGED,
  "setup.complete": NOT_LOGGED,
  "socialProviders.update": NOT_LOGGED,
  "storageDestinations.create": NOT_LOGGED,
  "storageDestinations.update": NOT_LOGGED,
  "cloudOperator.saveTurnstile": NOT_LOGGED,
  "cloudOperatorBilling.update": NOT_LOGGED,
  "cloudSignup.create": NOT_LOGGED,
  "cloudSignup.resend": NOT_LOGGED,
  "cloudSignup.verify": NOT_LOGGED,
  "dataImports.create": MULTIPART_SIZE_ONLY,
  "activations.offlineActivate": OFFLINE_REDACTED,
  "activations.offlineRefresh": OFFLINE_REDACTED,
  "activations.offlineDeactivate": OFFLINE_REDACTED,
  "licenses.bulkPreview": BULK_PREVIEW_ID,
  "licenses.bulkApply": BULK_PREVIEW_ID,
};

const SECRET_OPERATIONS_COVERED = [
  "activationLinks.create",
  "apiKeys.create",
  "emailOutbox.get",
  "emailSender.update",
  "licenses.create",
  "licenses.rotateKey",
  "onboarding.testLicense",
  "roots.backup",
  "roots.import",
  "roots.moveToChain",
  "storeSocialProviders.update",
  "products.restore",
  "trials.create",
  "chatIntegrations.create",
  "chatIntegrations.update",
  "paymentLinks.create",
  "paymentLinks.resend",
  "stripeConnections.create",
  "stripeConnections.reconnect",
  "webhooks.create",
  "webhooks.rotateSecret",
  "dataExports.create",
  "dataImports.apply",
  "vendorMove.start",
  "artifactStorage.put",
  "providers.create",
  "providers.update",
  "resellers.create",
  "resellers.regenerateExchangeToken",
  "resellerExchange.configure",
  "emissionReports.configurePull",
  "kmsKeys.create",
  "airgap.createBatch",
  "siem.create",
  "siem.update",
  "sso.create",
  "sso.update",
  "scimTokens.create",
];

function secretOperations(): { operationId: string; secrets: string[] }[] {
  const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } }) as unknown as {
    paths: Record<string, Record<string, { "x-secrets"?: string[]; operationId?: string }>>;
  };
  return Object.values(doc.paths).flatMap((item) =>
    Object.values(item).flatMap((operation) =>
      operation["x-secrets"] && operation.operationId
        ? [{ operationId: operation.operationId, secrets: operation["x-secrets"] }]
        : [],
    ),
  );
}

test("every operation with x-secrets is covered or excluded with a reason", () => {
  const found = secretOperations()
    .map((operation) => operation.operationId)
    .sort();
  expect(found).toEqual([...SECRET_OPERATIONS_COVERED, ...Object.keys(SECRET_OPERATIONS_NOT_COVERED)].sort());
});

test("the operations that log a vendor and carry secrets leave one row each with no secret value anywhere", async () => {
  const secretNames = new Map(secretOperations().map((operation) => [operation.operationId, operation.secrets]));
  const real: string[] = [];
  let setup: Awaited<ReturnType<typeof withRoot>> | undefined;
  await withRealSink(async () => {
    setup = await withRoot(harness);
    const { owner, path } = setup;
    const created = await harness.request(owner, "POST", "/v1/api-keys", {
      name: "sentinel-key",
      scopes: [API_KEY_SCOPES[0]],
    });
    expect(created.status).toBe(201);
    real.push((created.json as { secret: string }).secret);
    const backup = await harness.request(owner, "POST", `${path}/root/backup`);
    expect(backup.status).toBe(200);
    const file = (backup.json as { file: { privateKey: string } }).file;
    real.push(file.privateKey);
    const imported = await harness.request(owner, "POST", `${path}/root/import`, { file });
    expect(imported.status).toBe(200);
    const restored = await harness.request(owner, "POST", "/v1/products/restore", {
      slug: "sentinel-restore",
      name: "Sentinel restore",
      roots: [file],
    });
    expect(restored.status).toBeGreaterThanOrEqual(400);
    const plan = await harness.request(owner, "POST", "/v1/plans", {
      productId: setup.scope.productId,
      slug: "sentinel-plan",
      name: "Sentinel plan",
    });
    const customer = await harness.request(owner, "POST", "/v1/customers", { name: "Sentinel customer" });
    const license = await harness.request(owner, "POST", "/v1/licenses", {
      planId: (plan.json as { id: string }).id,
      customerId: (customer.json as { id: string }).id,
      term: "perpetual",
    });
    expect(license.status).toBe(201);
    real.push((license.json as { licenseKey: string }).licenseKey);
    const rotated = await harness.request(
      owner,
      "POST",
      `/v1/licenses/${(license.json as { license: { id: string } }).license.id}/rotate-key`,
    );
    expect(rotated.status).toBe(200);
    real.push((rotated.json as { licenseKey: string }).licenseKey);
    const onboardingLicense = await harness.request(owner, "POST", "/v1/onboarding/test-license", {
      productId: setup.scope.productId,
    });
    expect(onboardingLicense.status).toBe(200);
    real.push((onboardingLicense.json as { licenseKey: string }).licenseKey);
    const activationLink = await harness.request(
      owner,
      "POST",
      `/v1/licenses/${(license.json as { license: { id: string } }).license.id}/activation-links`,
    );
    expect(activationLink.status).toBe(201);
    real.push((activationLink.json as { url: string }).url);
    const trialPlan = await harness.request(owner, "POST", "/v1/plans", {
      productId: setup.scope.productId,
      slug: "sentinel-trial",
      name: "Sentinel trial",
      termDefault: "trial",
    });
    expect(trialPlan.status).toBe(201);
    const trialCustomer = await harness.request(owner, "POST", "/v1/customers", { name: "Sentinel trial customer" });
    const trial = await harness.request(owner, "POST", "/v1/trials", {
      productId: setup.scope.productId,
      customerId: (trialCustomer.json as { id: string }).id,
    });
    expect(trial.status).toBe(201);
    real.push((trial.json as { licenseKey: string }).licenseKey);
    await harness.db
      .update(storeSettings)
      .set({ paymentLinksEnabled: true })
      .where(eq(storeSettings.productId, setup.scope.productId));
    const payer = await harness.request(owner, "POST", "/v1/customers", {
      name: "Sentinel payer",
      contacts: [{ email: "payer@sentinel.test" }],
    });
    const link = await harness.request(owner, "POST", "/v1/payment-links", {
      customerId: (payer.json as { id: string }).id,
      contactEmail: "payer@sentinel.test",
      planId: (plan.json as { id: string }).id,
      term: "fixed",
      interval: "P1Y",
      amount: 120_000,
    });
    expect(link.status).toBe(201);
    real.push((link.json as { url: string }).url);
    const resent = await harness.request(
      owner,
      "POST",
      `/v1/payment-links/${(link.json as { paymentLink: { id: string } }).paymentLink.id}/resend`,
    );
    expect(resent.status).toBe(200);
    real.push((resent.json as { url: string }).url);
    const chatUrl = "https://hooks.slack.com/services/T000/B000/SENTINELCHATTOKEN";
    const chat = await harness.request(owner, "POST", "/v1/chat-integrations", {
      provider: "slack",
      name: "Sentinel chat",
      url: chatUrl,
      eventTypes: ["order.mismatch"],
    });
    expect(chat.status).toBe(201);
    real.push(chatUrl);
    const chatUpdatedUrl = "https://hooks.slack.com/services/T000/B000/SENTINELCHATROTATED";
    const chatUpdated = await harness.request(
      owner,
      "PATCH",
      `/v1/chat-integrations/${(chat.json as { id: string }).id}`,
      { url: chatUpdatedUrl },
    );
    expect(chatUpdated.status).toBe(200);
    real.push(chatUpdatedUrl);
    const hook = await harness.request(owner, "POST", "/v1/webhooks", {
      url: "https://93.184.216.34/sentinel",
      events: ["license.created"],
    });
    expect(hook.status).toBe(201);
    real.push((hook.json as { signingSecret: string }).signingSecret);
    const hookRotated = await harness.request(
      owner,
      "POST",
      `/v1/webhooks/${(hook.json as { webhook: { id: string } }).webhook.id}/rotate-secret`,
    );
    expect(hookRotated.status).toBe(200);
    real.push((hookRotated.json as { signingSecret: string }).signingSecret);
    const socialSecret = "sentinel-social-secret-0123456789abcdef";
    const social = await harness.request(owner, "PUT", "/v1/store-social-providers/github", {
      clientId: "sentinel-client",
      clientSecret: socialSecret,
    });
    expect(social.status).toBe(200);
    real.push(socialSecret);
    const smtpPassword = "sentinel-smtp-password-0123456789abcdef";
    const outbound = harness.deps.outbound;
    harness.deps.outbound = createOutboundHttp({
      ...publicOutboundNetwork({
        blockedAddresses: () => [],
        plainHttpAllowlist: [],
        labResolve: async (hostname) => (hostname === "smtp.vendor.test" ? ["93.184.216.34"] : []),
        limits: () => outboundLimits(harness.db),
      }),
    });
    const sender = await harness
      .request(owner, "PUT", "/v1/email-settings", {
        fromAddress: "hello@vendor.test",
        fromName: null,
        dkimSelector: null,
        smtp: { host: "smtp.vendor.test", port: 587, security: "starttls", username: "mailer", password: smtpPassword },
      })
      .finally(() => {
        harness.deps.outbound = outbound;
      });
    expect(sender.status).toBe(200);
    real.push(smtpPassword);
    const outboxToken = "sentinel-outbox-token-0123456789abcdef";
    const queued = await harness.db.transaction((tx) =>
      enqueueTemplatedEmail(tx, harness.deps, {
        key: "magic_link",
        to: "buyer@outside.test",
        locale: "en",
        vendor: { id: owner.vendorId, mode: "test" },
        values: { "link.url": `https://store.vendor.test/sign-in#token=${outboxToken}`, "link.minutes": "15" },
      }),
    );
    const preview = await harness.request(owner, "GET", `/v1/email-outbox/${queued}`);
    expect(preview.status).toBe(200);
    expect(JSON.stringify(preview.json)).toContain(outboxToken);
    real.push(outboxToken);
    const moved = await harness.request(owner, "POST", `${path}/root/chain`, { file });
    expect(moved.status).toBe(200);
    const stripe = new FakeStripe();
    harness.deps.stripe = stripe;
    const stripeKey = "rk_test_SentinelStripeKey0000000000000000";
    const rolledKey = "rk_test_SentinelStripeRolledKey000000000";
    stripe.accounts.set(rolledKey, fakeAccountIdOf(stripeKey));
    const connected = await harness.request(owner, "POST", "/v1/stripe/connections", { secretKey: stripeKey });
    expect(connected.status).toBe(201);
    const connectionId = (connected.json as { connection: { id: string } }).connection.id;
    real.push(...[...stripe.endpoints.values()].map((endpoint) => endpoint.secret));
    const reconnected = await harness.request(owner, "POST", `/v1/stripe/connections/${connectionId}/reconnect`, {
      secretKey: rolledKey,
    });
    expect(reconnected.status).toBe(200);
    real.push(stripeKey, rolledKey, ...[...stripe.endpoints.values()].map((endpoint) => endpoint.secret));
    const exportPassphrase = "sentinel-export-passphrase-0123456789";
    const exported = await harness.request(owner, "POST", "/v1/cloud/exports", {
      scope: "test",
      passphrase: exportPassphrase,
    });
    expect(exported.status).toBe(201);
    real.push(exportPassphrase);
    const importPassphrase = "sentinel-import-passphrase-0123456789";
    const applied = await harness.request(
      owner,
      "POST",
      `/v1/cloud/imports/${newId("imp_", harness.clock.now())}/apply`,
      {
        passphrase: importPassphrase,
      },
    );
    expect(applied.status).toBe(404);
    real.push(importPassphrase);
    const movePassphrase = "sentinel-move-passphrase-0123456789ab";
    await harness.request(owner, "POST", "/v1/cloud/vendor/move", {
      url: "https://licenses.sentinel.test",
      passphrase: movePassphrase,
    });
    real.push(movePassphrase);
    const storageSecret = "sentinel-storage-secret-0123456789abcdef";
    await harness.request(owner, "PUT", "/v1/artifact-storage", {
      kind: "s3",
      config: { region: "us-east-1", bucket: "sentinel-releases" },
      credentials: { accessKeyId: "AKIASENTINEL", secretAccessKey: storageSecret },
    });
    real.push(storageSecret);
    const providerKey = "sentinel-provider-api-key-0123456789ab";
    const providerHook = "sentinel-provider-webhook-0123456789ab";
    await harness.request(owner, "POST", "/v1/providers", {
      kind: "paddle",
      apiKey: providerKey,
      webhookSecret: providerHook,
    });
    real.push(providerKey, providerHook);
    const providerRolled = "sentinel-provider-rolled-key-01234567";
    await harness.request(owner, "PATCH", `/v1/providers/${newId("ppv_", harness.clock.now())}`, {
      apiKey: providerRolled,
    });
    real.push(providerRolled);
    const reseller = await harness.request(owner, "POST", "/v1/resellers", {
      productId: setup.scope.productId,
      slug: "sentinel-reseller",
      name: "Sentinel reseller",
      topology: "server",
      contactEmail: "ops@sentinel.test",
      ceiling: { features: ["*"], limits: {}, mac: 10 },
    });
    expect(reseller.status).toBe(201);
    real.push((reseller.json as { exchangeToken: string }).exchangeToken);
    const regenerated = await harness.request(
      owner,
      "POST",
      `/v1/resellers/${(reseller.json as { id: string }).id}/exchange-token`,
    );
    expect(regenerated.status).toBe(200);
    real.push((regenerated.json as { exchangeToken: string }).exchangeToken);
    const exchangeToken = "mk_rsx_sentinel-exchange-token-0123456789abcdef";
    await harness.request(owner, "PUT", `/v1/products/${setup.scope.productId}/reseller-exchange`, {
      url: "https://licenses.sentinel.test",
      token: exchangeToken,
    });
    real.push(exchangeToken);
    const reportPullKey = "mk_test_sentinel-report-pull-key-0123456789";
    const pulled = await harness.request(
      owner,
      "PUT",
      `/v1/resellers/${(reseller.json as { id: string }).id}/report-pull`,
      { url: "https://licenses.partner-sentinel.test", apiKey: reportPullKey },
    );
    expect(pulled.status).toBe(200);
    real.push(reportPullKey);
    const batchLine = "sentinel-airgap-batch-line-0123456789abcdef";
    const batch = await harness.request(owner, "POST", "/v1/airgap/batches", {
      productId: setup.scope.productId,
      file: batchLine,
    });
    expect(batch.status).toBe(201);
    real.push(batchLine);
    const kmsToken = "sentinel-kms-token-0123456789abcdef01234";
    await harness.request(owner, "POST", "/v1/kms-keys", {
      provider: "pkcs11",
      mldsaKeyRef: "sentinel-mldsa",
      ed25519KeyRef: "sentinel-ed25519",
      purpose: "issuer",
      credentials: { label: "sentinel", pin: kmsToken },
    });
    real.push(kmsToken);
    const siemToken = "sentinel-siem-token-0123456789abcdef0123";
    const siemRolled = "sentinel-siem-rolled-token-0123456789abcd";
    await harness.request(owner, "POST", "/v1/siem/destinations", {
      name: "Sentinel SIEM",
      provider: "splunk",
      config: { endpoint: "https://siem.sentinel.test" },
      secrets: { token: siemToken },
    });
    await harness.request(owner, "PATCH", `/v1/siem/destinations/${newId("siem_", harness.clock.now())}`, {
      secrets: { token: siemRolled },
    });
    real.push(siemToken, siemRolled);
    const ssoSecret = "sentinel-sso-client-secret-0123456789abcdef";
    const ssoRolled = "sentinel-sso-rolled-secret-0123456789abcdef";
    await harness.request(owner, "POST", "/v1/sso/connections", {
      protocol: "oidc",
      name: "Sentinel SSO",
      issuer: "https://idp.sentinel.test",
      clientId: "sentinel-client",
      clientSecret: ssoSecret,
      domainIds: [],
    });
    await harness.request(owner, "PATCH", `/v1/sso/connections/${newId("sso_", harness.clock.now())}`, {
      protocol: "oidc",
      clientSecret: ssoRolled,
    });
    real.push(ssoSecret, ssoRolled);
    const scimConnectionId = newId("sso_", harness.clock.now());
    await harness.db.insert(ssoConnections).values({
      id: scimConnectionId,
      vendorId: owner.vendorId,
      protocol: "oidc",
      name: "Sentinel SCIM connection",
      config: {},
    });
    const scim = await harness.request(owner, "POST", "/v1/scim/tokens", {
      ssoConnectionId: scimConnectionId,
      expiresInDays: 30,
    });
    expect(scim.status).toBe(201);
    real.push((scim.json as { token: string }).token);
  });
  if (!setup) {
    throw new Error("the setup did not run");
  }
  const rows = await rowsOf(setup.owner.vendorId);
  for (const operationId of SECRET_OPERATIONS_COVERED) {
    expect(secretNames.get(operationId)?.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.operationId === operationId)).toHaveLength(1);
  }
  expect(real.every((value) => value.length >= 32)).toBe(true);
  for (const row of rows) {
    const text = JSON.stringify(row);
    for (const value of real) {
      expect(text).not.toContain(value);
    }
  }
  const imports = rows.find((row) => row.operationId === "roots.import");
  expect(JSON.stringify(imports?.requestBodyRedacted)).toContain(REDACTED);
});

test("a handler that writes and throws inside its transaction still leaves a log and no rows", async () => {
  const who = await vendor("owner");
  const failing = defineRoute({
    method: "post",
    path: "/v1/gadgets/explode",
    operationId: "gadgets.explode",
    policy: requireCredential,
    request: body(z.strictObject({ name: z.string() })),
    responses: { 200: json(z.object({ ok: z.boolean() })), ...problemResponses },
  });
  const explodeRoutes = {
    file: "gadgets/gadgets.explode.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(failing, async (c) => {
        await c.var.deps.db.transaction(async (tx) => {
          await tx.execute(
            sql`insert into vendors (id, name, slug) values (${"ven_ROLLBACK0000000000000000A"}, 'x', 'rollback-x')`,
          );
          throw new Error("boom");
        });
        return c.json({ ok: true }, 200);
      });
    },
  };
  const authz = { ...AUTHZ_MATRIX, "gadgets.explode": { permission: "settings:manage" } };
  const response = await withRealSink(() =>
    harness
      .withRoutes([...ROUTE_MODULES, explodeRoutes], authz)
      .request(who, "POST", "/v1/gadgets/explode", { name: "n" }),
  );
  expect(response.status).toBe(500);
  const [row] = await rowsOf(who.vendorId);
  expect(row).toMatchObject({ status: 500, code: "internal_error", operationId: "gadgets.explode" });
  const inserted = await harness.db.execute(sql`select 1 from vendors where id = ${"ven_ROLLBACK0000000000000000A"}`);
  expect(inserted).toHaveLength(0);
});

test("a product id that is not a product of the vendor in that mode is stored as null", async () => {
  const who = await vendor();
  await store(entry(who, { productId: "prod_doesnotexist" }));
  const [row] = await rowsOf(who.vendorId);
  expect(row?.productId).toBeNull();
});

test("the vendor never reads the logs of an aggregate reseller and reads them once its access is full", async () => {
  const owner = await vendor("owner");
  const viewer: TestPrincipal = { ...owner, role: "viewer" };
  const reseller: TestPrincipal = {
    ...owner,
    resellerId: fixtureId(random, "rsl_"),
    resellerRole: "reseller_admin",
  };
  await harness.request(reseller, "GET", "/v1/me");
  let created: { id: string } | undefined;
  await withRealSink(async () => {
    const response = await harness.request(reseller, "POST", "/v1/customers", {
      name: "Reseller Buyer Ltd",
      contacts: [{ email: "buyer@reseller-client.example", name: "Buyer" }],
    });
    expect(response.status).toBe(201);
    created = response.json as { id: string };
    expect((await harness.request(reseller, "GET", "/v1/customers")).status).toBe(200);
    expect((await harness.request(owner, "GET", `/v1/customers/${created.id}`)).status).toBe(404);
  });
  const stored = (await rowsOf(owner.vendorId)).filter((row) => row.resellerId === reseller.resellerId);
  expect(stored.map((row) => row.method).sort()).toEqual(["GET", "POST"]);
  for (const reader of [owner, viewer]) {
    const listed = await harness.request(reader, "GET", "/v1/dev/request-logs?limit=100");
    expect(listed.text).not.toContain("Reseller Buyer Ltd");
    const ids = (listed.json as { data: { id: string }[] }).data.map((row) => row.id);
    for (const row of stored) {
      expect(ids).not.toContain(row.id);
      expect((await harness.request(reader, "GET", `/v1/dev/request-logs/${row.id}`)).status).toBe(404);
    }
  }
  await harness.db
    .update(resellers)
    .set({ vendorAccess: "full" })
    .where(eq(resellers.id, reseller.resellerId as string));
  const [post] = stored.filter((row) => row.method === "POST");
  const detail = await harness.request(owner, "GET", `/v1/dev/request-logs/${post?.id}`);
  expect(detail.status).toBe(200);
  expect(detail.text).toContain("Reseller Buyer Ltd");
  expect((await listFor(owner, "?limit=100")).map((row) => row.id)).toContain(post?.id as string);
});

test("a request of an instance of a reseller's license, failed or not, is stored with that reseller", async () => {
  const who = await vendor();
  const ctx = createFixtureContext(harness.sql, {
    seed: `request-logs:instance-reseller:${who.vendorId}`,
    tenant: { vendorId: who.vendorId, mode: "test", resellerId: fixtureId(random, "rsl_") },
  });
  await makeProduct(ctx);
  await makeReseller(ctx);
  const license = await makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
  const activation = await makeActivation(ctx, { license });
  const instance = (credentialId: string | null) =>
    entry(who, {
      credentialKind: "instance",
      credentialId,
      licenseId: license.id as string,
      productId: ctx.tenant.productId,
      operationId: null,
      method: "POST",
      route: "/v1/instance/activate",
      path: "/v1/instance/activate",
      responseBody: { code: "max_activations_reached" },
    });
  await store(instance(activation.id as string));
  await store(instance(null));
  const rows = await rowsOf(who.vendorId);
  expect(rows.map((row) => row.resellerId)).toEqual([ctx.tenant.resellerId, ctx.tenant.resellerId]);
});

test("a member whose product grants close a product never reads the logs of that product or of no product", async () => {
  const owner = await vendor("owner");
  const sales: TestPrincipal = { ...owner, role: "sales" };
  await harness.request(sales, "GET", "/v1/me");
  const productOf = async (label: string) => {
    const ctx = createFixtureContext(harness.sql, {
      seed: `request-logs:grants:${label}:${owner.vendorId}`,
      tenant: { vendorId: owner.vendorId, mode: "test", resellerId: null },
    });
    await makeProduct(ctx);
    return ctx.tenant.productId;
  };
  const closed = await productOf("closed");
  const open = await productOf("open");
  await harness.db.insert(productRoleGrants).values({
    id: fixtureId(random, "prg_"),
    vendorId: owner.vendorId,
    productId: closed,
    subjectKind: "user",
    subjectId: tenantUserId(owner.vendorId, "sales"),
    role: "viewer",
    createdBy: tenantUserId(owner.vendorId, "owner"),
  });
  const write = (productId: string | null) =>
    entry(owner, { method: "POST", route: "/v1/licenses", operationId: "licenses.create", productId });
  const read = entry(owner, { operationId: "licenses.get", route: "/v1/licenses/{id}", productId: closed });
  const shown = write(open);
  const rows = [write(closed), shown, write(null), read];
  for (const row of rows) {
    await store(row);
  }
  const requestIds = (await listFor(sales, "?limit=100")).map((row) => row.requestId).sort();
  expect(requestIds).toEqual([shown.requestId, read.requestId].sort());
  expect((await listFor(owner, "?limit=100")).map((row) => row.requestId).sort()).toEqual(
    rows.map((row) => row.requestId).sort(),
  );
});

test("a request without a product id in its path takes the product id of its response, never the one of its body", async () => {
  const who = await vendor();
  const ctx = createFixtureContext(harness.sql, {
    seed: `request-logs:body-product:${who.vendorId}`,
    tenant: { vendorId: who.vendorId, mode: "test", resellerId: null },
  });
  await makeProduct(ctx);
  const productId = ctx.tenant.productId;
  harness.requestLogs.length = 0;
  await client().request(who, "GET", `/v1/gadgets/${productId}`);
  await client().request(who, "POST", "/v1/gadgets/rotate", { name: "n", password: "p", productId });
  expect(harness.requestLogs.map((logged) => logged.productId)).toEqual([productId, null]);
});

test("the requests of instances are shown to whoever reads licenses, only for the products they read", async () => {
  const owner = await vendor("owner");
  const sales: TestPrincipal = { ...owner, role: "sales" };
  const support: TestPrincipal = { ...owner, role: "support" };
  const developer: TestPrincipal = { ...owner, role: "developer" };
  for (const member of [sales, support, developer]) {
    await harness.request(member, "GET", "/v1/me");
  }
  const productOf = async (label: string) => {
    const ctx = createFixtureContext(harness.sql, {
      seed: `request-logs:instances:${label}:${owner.vendorId}`,
      tenant: { vendorId: owner.vendorId, mode: "test", resellerId: null },
    });
    await makeProduct(ctx);
    return ctx.tenant.productId;
  };
  const shown = await productOf("shown");
  const closed = await productOf("closed");
  const noLicenses = fixtureId(random, "rol_");
  await harness.db
    .insert(roleDefinitions)
    .values({ id: noLicenses, vendorId: owner.vendorId, name: "No licenses", permissions: ["products:manage=read"] });
  const grant = (role: TestPrincipal["role"], productId: string) => ({
    id: fixtureId(random, "prg_"),
    vendorId: owner.vendorId,
    productId,
    subjectKind: "user" as const,
    subjectId: tenantUserId(owner.vendorId, role ?? "owner"),
    customRoleId: noLicenses,
    createdBy: tenantUserId(owner.vendorId, "owner"),
  });
  await harness.db
    .insert(productRoleGrants)
    .values([grant("sales", closed), grant("support", shown), grant("support", closed)]);
  const instance = (productId: string) =>
    entry(owner, {
      credentialKind: "instance",
      credentialId: fixtureId(random, "act_"),
      instanceJkt: `jkt-${productId}`,
      productId,
      operationId: null,
      method: "POST",
      route: "/v1/instance/activate",
      path: "/v1/instance/activate",
      status: 409,
      code: "instance_limit_reached",
      requestBody: { request: REDACTED },
    });
  const inShown = instance(shown);
  const inClosed = instance(closed);
  await store(inShown);
  await store(inClosed);
  const instanceRows = async (who: TestPrincipal) =>
    (await listFor(who, "?credentialKind=instance&limit=100")).map((row) => row.requestId).sort();
  const idOf = async (requestId: string) =>
    (await listFor(owner, `?requestId=${requestId}`)).map((row) => row.id)[0] ?? "";
  expect(await instanceRows(owner)).toEqual([inShown.requestId, inClosed.requestId].sort());
  expect(await instanceRows(developer)).toEqual([inShown.requestId, inClosed.requestId].sort());
  expect(await instanceRows(sales)).toEqual([inShown.requestId]);
  expect(await instanceRows(support)).toEqual([]);
  const closedId = await idOf(inClosed.requestId);
  const detail = await harness.request(owner, "GET", `/v1/dev/request-logs/${closedId}`);
  expect(detail.status).toBe(200);
  expect(detail.json).toMatchObject({ credentialKind: "instance", requestBody: { request: REDACTED } });
  expect((await harness.request(sales, "GET", `/v1/dev/request-logs/${closedId}`)).status).toBe(404);
  expect((await harness.request(support, "GET", `/v1/dev/request-logs/${closedId}`)).status).toBe(404);
  const shownId = await idOf(inShown.requestId);
  expect((await harness.request(sales, "GET", `/v1/dev/request-logs/${shownId}`)).status).toBe(200);
  const stranger = await vendor("owner");
  expect(await instanceRows(stranger)).toEqual([]);
  expect((await harness.request(stranger, "GET", `/v1/dev/request-logs/${shownId}`)).status).toBe(404);
  const key: TestPrincipal = { ...owner, credential: "api_key", scopes: ["licenses:read"], productIds: [shown] };
  expect((await harness.request(key, "GET", "/v1/dev/request-logs?credentialKind=instance")).status).toBe(403);
  expect((await harness.request(key, "GET", `/v1/dev/request-logs/${shownId}`)).status).toBe(403);
});
