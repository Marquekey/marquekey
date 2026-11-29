import { beforeAll, expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { createDb } from "@marquekey/db";
import { emailOutbox } from "@marquekey/db/emails";
import { memberships } from "@marquekey/db/members";
import { API_ROLE, enableRowLevelSecurity, runtimeRoleStatements, WORKER_ROLE } from "@marquekey/db/rls";
import { instanceSettings } from "@marquekey/db/settings";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { vendors } from "@marquekey/db/vendors";
import { signInstanceRequest } from "@marquekey/format/sign";
import { newId } from "@marquekey/platform/ids";
import { numericDate } from "@marquekey/platform/time";
import { eq, sql } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  type Licensed,
  newInstance,
} from "../activations/testing/activations.fixtures.ts";
import {
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { requireCredential } from "./authz.ts";
import type { App, Deps } from "./context.ts";
import { withVendor } from "./db.ts";
import { defineRoute, json, problemResponses } from "./http.ts";
import { IDEMPOTENCY_HEADER } from "./idempotency.ts";
import { ROUTE_MODULES, type RouteModule } from "./routes.registry.ts";
import { discoverFeatureTasks } from "./tasks.registry.ts";
import type { FakeStripe } from "./testing/stripe.fake.ts";
import { type Harness, type RouteClient, type TestPrincipal, useHarness } from "./testing.ts";
import { workerTasks } from "./worker.ts";

const harness = useHarness("isolation_cloud");
const UNFILTERED_OPERATION = "unfiltered.products";
const VENDOR_DOMAIN = "vendors.test";
const random = seededRandom("isolation-cloud:hosts");

function unfilteredProducts(): RouteModule {
  const list = defineRoute({
    method: "get",
    path: "/v1/unfiltered/products",
    operationId: UNFILTERED_OPERATION,
    policy: requireCredential,
    request: {},
    responses: { 200: json(z.object({ ids: z.array(z.string()) })), ...problemResponses },
  });
  return {
    file: "unfiltered/unfiltered.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(list, async (c) => {
        const rows = await c.var.deps.db.execute<{ id: string }>(sql`select id from products order by id`);
        return c.json({ ids: rows.map((row) => row.id) }, 200);
      });
    },
  };
}

const modules = [...ROUTE_MODULES, unfilteredProducts()];
const authz = { ...AUTHZ_MATRIX, [UNFILTERED_OPERATION]: { permission: "products:manage", scope: "products:read" } };

let cloud: RouteClient;
let cloudHarness: Harness;
let selfHosted: RouteClient;
let workerDeps: Deps;
let vendorJobDeps: Deps;
const vendorA: TestPrincipal = { vendorId: "", mode: "test", resellerId: null };
const vendorB: TestPrincipal = { vendorId: "", mode: "test", resellerId: null };
const products = { a: "", b: "" };

beforeAll(async () => {
  for (const statement of runtimeRoleStatements(null)) {
    await harness.sql.unsafe(statement);
  }
  await enableRowLevelSecurity(harness.sql);
  const api = createDb(harness.config.DATABASE_URL, { max: 5, role: API_ROLE });
  const worker = createDb(harness.config.DATABASE_URL, { max: 2, role: WORKER_ROLE });
  cloud = harness.withRoutes(modules, authz, { ...harness.deps, db: api.db, rowLevelSecurity: true });
  selfHosted = harness.withRoutes(modules, authz, harness.deps);
  cloudHarness = { ...harness, request: cloud.request };
  await harness.db.insert(instanceSettings).values({ key: "cloud.vendorHostDomain", value: VENDOR_DOMAIN });
  workerDeps = { ...harness.deps, db: worker.db };
  vendorJobDeps = { ...harness.deps, db: api.db, rowLevelSecurity: true };
  Object.assign(vendorA, harness.principal());
  Object.assign(vendorB, harness.principal());
  for (const [key, principal] of [
    ["a", vendorA],
    ["b", vendorB],
  ] as const) {
    const ctx = createFixtureContext(harness.sql, {
      seed: `isolation-cloud:${key}`,
      tenant: { vendorId: principal.vendorId, mode: "test" },
    });
    await makeVendor(ctx);
    products[key] = (await makeProduct(ctx)).id;
  }
});

test("a service that forgets the vendor filter sees zero rows of other vendors in cloud", async () => {
  const leaked = await selfHosted.request(vendorA, "GET", "/v1/unfiltered/products");
  expect(leaked.status).toBe(200);
  expect(leaked.json).toEqual({ ids: [products.a, products.b].sort() });
  const scoped = await cloud.request(vendorA, "GET", "/v1/unfiltered/products");
  expect(scoped.status).toBe(200);
  expect(scoped.json).toEqual({ ids: [products.a] });
});

test("a vendor route reads and writes through marquekey_api and another vendor gets 404 without changes", async () => {
  const created = await cloud.request(
    vendorA,
    "POST",
    "/v1/customers",
    { name: "Globex", contacts: [{ email: "ops@globex.test" }] },
    { headers: { [IDEMPOTENCY_HEADER]: "isolation-cloud-create" } },
  );
  expect(created.status).toBe(201);
  const { id } = created.json as { id: string };
  const listed = await cloud.request(vendorA, "GET", "/v1/customers");
  expect((listed.json as { data: { id: string }[] }).data.map((row) => row.id)).toContain(id);
  expect((await cloud.request(vendorB, "GET", `/v1/customers/${id}`)).status).toBe(404);
  expect((await cloud.request(vendorB, "PATCH", `/v1/customers/${id}`, { name: "Taken" })).status).toBe(404);
  const after = await cloud.request(vendorA, "GET", `/v1/customers/${id}`);
  expect(after.json).toMatchObject({ id, name: "Globex" });
});

test("a session that belongs to two vendors with the selector on A neither reads nor changes B", async () => {
  const user = await harness.createUser({ vendorId: vendorA.vendorId, role: "owner" });
  await harness.db
    .insert(memberships)
    .values({ id: newId("mem_", harness.clock.now()), vendorId: vendorB.vendorId, userId: user.userId, role: "owner" });
  const customerOfB = await makeCustomer(
    createFixtureContext(harness.sql, {
      seed: "isolation-cloud:two-vendors",
      tenant: { vendorId: vendorB.vendorId, productId: products.b, mode: "test" },
    }),
  );
  const selector: TestPrincipal = { ...vendorA, userId: user.userId, role: "owner" };
  for (const client of [selfHosted, cloud]) {
    expect((await client.request(selector, "GET", `/v1/customers/${customerOfB.id}`)).status).toBe(404);
    expect((await client.request(selector, "PATCH", `/v1/customers/${customerOfB.id}`, { name: "Taken" })).status).toBe(
      404,
    );
    const listed = await client.request(selector, "GET", "/v1/customers");
    expect((listed.json as { data: { id: string }[] }).data.map((row) => row.id)).not.toContain(customerOfB.id);
  }
  const [row] = await harness.db.execute<{ name: string }>(
    sql`select name from customers where id = ${customerOfB.id}`,
  );
  expect(row?.name).toBe(customerOfB.name);
});

test("a job that works vendor by vendor and forgets the filter reads zero rows of any vendor", async () => {
  const given = new Map<string, Deps>();
  const recorder = {
    tasks: (of: Deps) => ({
      "cloud.deletion.purge": {
        run: async () => {
          given.set("each", of);
        },
      },
      "webhooks.deliver": {
        run: async () => {
          given.set("all", of);
        },
      },
    }),
  };
  const features = (await discoverFeatureTasks()).map((feature) => ({
    tasks: (of: Deps) => {
      const { "cloud.deletion.purge": _purge, "webhooks.deliver": _deliver, ...rest } = feature.tasks?.(of) ?? {};
      return rest;
    },
  }));
  const tasks = workerTasks({ all: workerDeps, each: vendorJobDeps }, [...features, recorder]);
  await tasks["cloud.deletion.purge"]?.run();
  await tasks["webhooks.deliver"]?.run();
  const unfiltered = async (deps: Deps | undefined) =>
    (await (deps as Deps).db.execute<{ id: string }>(sql`select id from products`))
      .map((row) => row.id)
      .filter((id) => id === products.a || id === products.b)
      .sort();
  expect(await unfiltered(given.get("each"))).toEqual([]);
  expect(await unfiltered(await withVendor(given.get("each") as Deps, vendorA.vendorId))).toEqual([products.a]);
  expect(await unfiltered(given.get("all"))).toEqual([products.a, products.b].sort());
});

async function vendorHost(vendorId: string): Promise<string> {
  const [vendor] = await harness.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  return `${vendor?.slug}.${VENDOR_DOMAIN}`;
}

let addresses = 0;
const nextIp = () => {
  addresses += 1;
  return `198.51.100.${addresses}`;
};

async function activateOn(host: string, setup: Licensed, instance: Instance) {
  const { token } = await activationFixtures(harness).activationRequest(setup, instance);
  return cloud.request(null, "POST", `http://${host}/v1/instance/activate`, { request: token }, { ip: nextIp() });
}

async function signedOn(host: string, path: string, setup: Licensed, instance: Instance, body: unknown) {
  const url = `http://${host}${path}`;
  const headers = await signInstanceRequest({
    method: "POST",
    url,
    body: JSON.stringify(body),
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: numericDate(harness.clock.now()),
  });
  return cloud.request(null, "POST", url, body, { headers, ip: nextIp() });
}

test("an instance activates, refreshes and beats on the host of its vendor and gets 404 on the host of another", async () => {
  const fixtures = activationFixtures(harness);
  const [a, b] = [await fixtures.licensed(), await fixtures.licensed()];
  const [hostA, hostB] = [await vendorHost(a.scope.vendorId), await vendorHost(b.scope.vendorId)];
  const instance = await newInstance();
  const foreign = await activateOn(hostB, a, instance);
  expect(foreign.status).toBe(404);
  expect(foreign.json).toMatchObject({ code: "not_found" });
  expect((await activateOn("api.example.test", b, await newInstance())).status).toBe(201);
  expect((await activateOn(hostA, a, instance)).status).toBe(201);
  for (const [path, body] of [
    ["/v1/instance/refresh", {}],
    ["/v1/instance/heartbeat", { usage: {} }],
  ] as const) {
    expect((await signedOn(hostA, path, a, instance, body)).status).toBe(200);
    const crossed = await signedOn(hostB, path, a, instance, body);
    expect(crossed.status).toBe(404);
    expect(crossed.json).toMatchObject({ code: "not_found" });
  }
  const revocations = (host: string) =>
    cloud.request(null, "GET", `http://${host}/v1/instance/revocations?aud=${a.scope.productId}&mod=test`);
  expect((await revocations(hostA)).status).toBe(204);
  expect((await revocations(hostB)).status).toBe(204);
});

test("a host under the vendor domain without a live vendor answers 404 to activate and to refresh", async () => {
  const fixtures = activationFixtures(harness);
  const setup = await fixtures.licensed();
  const instance = await newInstance();
  const orphan = `nobody-${addresses}.${VENDOR_DOMAIN}`;
  const refused = await activateOn(orphan, setup, instance);
  expect([refused.status, (refused.json as { code?: string }).code]).toEqual([404, "not_found"]);
  expect((await activateOn(await vendorHost(setup.scope.vendorId), setup, instance)).status).toBe(201);
  const crossed = await signedOn(orphan, "/v1/instance/refresh", setup, instance, {});
  expect([crossed.status, (crossed.json as { code?: string }).code]).toEqual([404, "not_found"]);
});

function cookieOf(setCookies: string[], name: string): string {
  const line = setCookies.find((entry) => entry.startsWith(`${name}=`)) ?? "";
  return line.slice(0, line.indexOf(";"));
}

async function magicLinkOf(vendorId: string): Promise<string> {
  const [row] = await harness.db.delete(emailOutbox).where(eq(emailOutbox.vendorId, vendorId)).returning();
  if (!row) {
    throw new Error("no magic link email");
  }
  const payload = await harness.deps.secrets.open(harness.db, { vendorId }, row.payloadEnc, `email_outbox:${row.id}`);
  return /\/store\/sign-in#token=(mk_ml_[A-Za-z0-9_-]+)/.exec(JSON.parse(payload).text)?.[1] ?? "";
}

function storeCall(host: string, cookie?: string) {
  const origin = `http://${host}`;
  return (method: string, path: string, body?: unknown) =>
    cloud.request(null, method, `${origin}${path}`, body, {
      headers: { origin, "x-store-mode": "test", ...(cookie === undefined ? {} : { cookie }) },
    });
}

test("the store, the portal, the public routes and the webhook of each vendor run through marquekey_api on its host", async () => {
  const [a, b] = [await openShop(harness, random), await openShop(harness, random)];
  const [hostA, hostB] = [await vendorHost(a.vendorId), await vendorHost(b.vendorId)];
  const anonymousA = storeCall(hostA);
  expect((await anonymousA("GET", `/v1/store/${a.slug}/catalog`)).status).toBe(200);
  expect((await storeCall(hostB)("GET", `/v1/store/${a.slug}/catalog`)).status).toBe(404);
  const products = await anonymousA("GET", "/v1/store/products");
  expect((products.json as { data: { slug: string }[] }).data.map((row) => row.slug)).toEqual([a.slug]);
  const catalog = await anonymousA("GET", `/v1/public/products/${a.slug}/catalog`);
  expect(catalog.status).toBe(200);
  expect(JSON.stringify(catalog.json)).toContain(`http://${hostA}/test/store/${a.slug}/buy`);
  expect((await storeCall(hostB)("GET", `/v1/public/products/${a.slug}/catalog`)).status).toBe(404);
  const links = await cloud.request(null, "GET", `/v1/public/links?product=${a.productId}&mode=test`);
  expect(links.status).toBe(200);

  expect((await anonymousA("POST", "/v1/store/auth/magic-link", { email: "buyer@vendor-a.test" })).status).toBe(200);
  const verified = await anonymousA("POST", "/v1/store/auth/magic-link/verify", {
    token: await magicLinkOf(a.vendorId),
  });
  expect(verified.status).toBe(200);
  const setCookies = verified.headers.getSetCookie();
  expect(setCookies.length).toBeGreaterThan(0);
  expect(setCookies.join("\n")).not.toMatch(/domain=/i);
  const session = cookieOf(setCookies, "mk_store_test");
  expect((await storeCall(hostA, session)("GET", "/v1/store/me")).status).toBe(200);
  expect((await storeCall(hostB, session)("GET", "/v1/store/me")).status).toBe(401);

  const buyer = await newBuyer(harness, a, random);
  const order = await placeOrder(cloudHarness, a, buyer, { storePlanId: a.preset, interval: "P1M", instances: 1 });
  const stripe = harness.deps.stripe as FakeStripe;
  const world = new StripeWorld(stripe, "cloudx");
  const paid = await world.paySubscription(harness, order, harness.clock.now());
  const event = { id: world.id("evt"), type: "checkout.session.completed", object: paid.sessionId };
  expect((await deliver(cloudHarness, stripe, a.connectionId, event)).status).toBe(200);
  const licenseId = (await orderRow(harness, order.id)).licenseId;
  expect(licenseId).not.toBeNull();
  const portal = (host: string) =>
    cloud.request(null, "GET", `http://${host}/v1/portal/licenses`, undefined, {
      headers: { origin: `http://${host}`, cookie: buyer.cookie, "x-store-mode": "test" },
    });
  const own = await portal(a.host);
  expect(own.status).toBe(200);
  expect((own.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([licenseId as string]);
  const crossed = await portal(b.host);
  expect(crossed.status).toBe(401);
});
