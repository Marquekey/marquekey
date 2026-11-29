import { afterAll, expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { firstVerifyMetrics, onboardingProgress } from "@marquekey/db/onboarding";
import { products } from "@marquekey/db/products";
import { vendors } from "@marquekey/db/vendors";
import { newId } from "@marquekey/platform/ids";
import { SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { activationFixtures, newInstance } from "../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { purges } from "./onboarding.purge.ts";

const harness = useHarness("onboarding_first_verify");
const fixtures = activationFixtures(harness);
const HOUR_MS = SECONDS.hour * 1000;
const WAIT_MS = 10_000;

interface TestLicenseResult {
  license: { id: string; contractEndsAt: string | null; status: string };
  licenseKey: string;
  isRotated: boolean;
}

interface SnippetResult {
  mode: string;
  code: string;
  server: string;
  publicKeys: { test: string | null; live: string | null };
}

const open: ReadableStreamDefaultReader<Uint8Array>[] = [];
afterAll(async () => {
  await Promise.allSettled(open.map((reader) => reader.cancel()));
});

async function withProduct() {
  const setup = await fixtures.licensed();
  const principal: TestPrincipal = { vendorId: setup.scope.vendorId, mode: "test", resellerId: null };
  const productId = setup.scope.productId;
  const origin = new Date(harness.clock.now().getTime() - 2 * HOUR_MS);
  await harness.db.update(vendors).set({ createdAt: origin }).where(eq(vendors.id, setup.scope.vendorId));
  await harness.db.update(products).set({ createdAt: origin }).where(eq(products.id, productId));
  return { setup, principal, productId };
}

const testLicense = (principal: TestPrincipal, productId: string) =>
  harness.request(principal, "POST", "/v1/onboarding/test-license", { productId });

let addresses = 0;

async function activateWith(setup: Awaited<ReturnType<typeof withProduct>>["setup"], licenseKey: string) {
  addresses += 1;
  const { token } = await fixtures.activationRequest(setup, await newInstance(), { licenseKey });
  return harness.request(null, "POST", "/v1/instance/activate", { request: token }, { ip: `198.19.0.${addresses}` });
}

const metricOf = async (setup: { scope: { vendorId: string; productId: string } }) =>
  (
    await harness.db
      .select()
      .from(firstVerifyMetrics)
      .where(
        and(
          eq(firstVerifyMetrics.vendorId, setup.scope.vendorId),
          eq(firstVerifyMetrics.productId, setup.scope.productId),
        ),
      )
  )[0];

const firstVerifyEvents = (vendorId: string) =>
  harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "onboarding.first_verify")));

test("the test license is created once with its terms and later calls rotate the key of the same license", async () => {
  const { principal, productId } = await withProduct();
  const created = await testLicense(principal, productId);
  expect(created.status).toBe(200);
  const first = created.json as TestLicenseResult;
  expect(first.isRotated).toBe(false);
  expect(first.licenseKey).toStartWith("mk_lic_test_");
  expect(first.license.contractEndsAt).toBe(new Date(harness.clock.now().getTime() + 30 * 86_400_000).toISOString());
  const detail = await harness.request(principal, "GET", `/v1/licenses/${first.license.id}`);
  expect((detail.json as { effective: { maxActivations: number } }).effective.maxActivations).toBe(3);
  expect(detail.text).not.toContain(first.licenseKey);

  const again = (await testLicense(principal, productId)).json as TestLicenseResult;
  expect(again.isRotated).toBe(true);
  expect(again.license.id).toBe(first.license.id);
  expect(again.licenseKey).not.toBe(first.licenseKey);
  const customers = await harness.request(principal, "GET", "/v1/customers");
  expect((customers.json as { data: { name: string }[] }).data.filter((c) => c.name === "Test customer")).toHaveLength(
    1,
  );

  await harness.request(principal, "DELETE", `/v1/licenses/${first.license.id}`);
  const recreated = (await testLicense(principal, productId)).json as TestLicenseResult;
  expect(recreated.isRotated).toBe(false);
  expect(recreated.license.id).not.toBe(first.license.id);
});

test("the test license is refused in live mode and without an active plan", async () => {
  const { principal, productId, setup } = await withProduct();
  const live = await testLicense({ ...principal, mode: "live" }, productId);
  expect(live.status).toBe(422);
  expect((live.json as { code: string }).code).toBe("mode_mismatch");
  await harness.sql`update plans set archived_at = now() where product_id = ${productId} and mode = 'test'`;
  const none = await testLicense(principal, productId);
  expect(none.status).toBe(409);
  expect((none.json as { code: string }).code).toBe("no_active_plan");
  expect(setup.plan.id).toBeString();
});

test("a developer and a CLI session of test create the test license; an API key and a viewer get 403", async () => {
  const { principal, productId } = await withProduct();
  const developer = await testLicense({ ...principal, role: "developer" }, productId);
  expect(developer.status).toBe(200);
  const cli = await testLicense({ ...principal, credential: "cli", modeMax: "test" }, productId);
  expect(cli.status).toBe(200);
  for (const mode of ["test", "live"] as const) {
    const key = await testLicense({ ...principal, mode, credential: "api_key", scopes: ["licenses:write"] }, productId);
    expect(key.status).toBe(403);
  }
  const viewer = await testLicense({ ...principal, role: "viewer" }, productId);
  expect(viewer.status).toBe(403);
});

test("the snippet carries the keys of the product and never a license key", async () => {
  const { principal, productId, setup } = await withProduct();
  const withoutLiveRoot = await harness.request(
    { ...principal, mode: "live" },
    "GET",
    `/v1/onboarding/snippet?product=${productId}`,
  );
  expect((withoutLiveRoot.json as { code: string }).code).toBe("root_required");
  const liveRoot = await harness.request(
    { ...setup.owner, mode: "live" },
    "POST",
    `/v1/products/${productId}/modes/live/root`,
  );
  expect(liveRoot.status).toBe(201);
  const test = await harness.request(principal, "GET", `/v1/onboarding/snippet?product=${productId}`);
  expect(test.status).toBe(200);
  const body = test.json as SnippetResult;
  expect(body.mode).toBe("test");
  expect(body.code).toContain(`"${productId}"`);
  expect(body.code).toContain(`publicKey: "${body.publicKeys.test}"`);
  expect(body.code).toContain("{{licenseKey}}");
  expect(body.code).not.toContain("mk_lic_");
  expect(body.publicKeys.test).toStartWith("mk_pub_test_");
  expect(body.publicKeys.live).toStartWith("mk_pub_live_");

  const go = await harness.request(principal, "GET", `/v1/onboarding/snippet?product=${productId}&lang=go&kind=cli`);
  expect((go.json as SnippetResult).code).toContain("PublicKeys: []string{");

  const live = await harness.request(
    { ...principal, mode: "live" },
    "GET",
    `/v1/onboarding/snippet?product=${productId}`,
  );
  const liveBody = live.json as SnippetResult;
  expect(liveBody.mode).toBe("live");
  expect(liveBody.code).toContain(`"${body.publicKeys.live}"`);
  expect(liveBody.code).not.toContain("licenseKey");
  expect(liveBody.code).not.toContain("activate");
  expect(liveBody.code).not.toContain(body.publicKeys.test as string);

  const missing = await harness.request(
    principal,
    "GET",
    `/v1/onboarding/snippet?product=${productId}&lang=go&kind=react`,
  );
  expect(missing.status).toBe(400);
});

test("the first test activation is measured once and later ones are not", async () => {
  const { setup, principal, productId } = await withProduct();
  const { licenseKey } = (await testLicense(principal, productId)).json as TestLicenseResult;
  const before = await metricOf(setup);
  expect(before).toMatchObject({ firstActivationAt: null, elapsedSeconds: null, source: "selfhosted" });
  expect(before?.testLicenseCreatedAt).not.toBeNull();

  harness.clock.advance(5 * 60_000);
  expect((await activateWith(setup, licenseKey)).status).toBe(201);
  const measured = await metricOf(setup);
  expect(measured?.elapsedSeconds).toBe(2 * 3600 + 5 * 60);
  expect(measured?.firstActivationAt).toEqual(harness.clock.now());

  harness.clock.advance(60_000);
  expect((await activateWith(setup, licenseKey)).status).toBe(201);
  expect(await metricOf(setup)).toEqual(measured);
  const recorded = await firstVerifyEvents(setup.scope.vendorId);
  expect(recorded).toHaveLength(1);
  expect(recorded[0]).toMatchObject({
    actorType: "system",
    mode: "test",
    data: { elapsedSeconds: 2 * 3600 + 5 * 60, source: "selfhosted" },
  });
});

test("an activation outside the window is not measured", async () => {
  const { setup, principal, productId } = await withProduct();
  const { licenseKey } = (await testLicense(principal, productId)).json as TestLicenseResult;
  harness.clock.advance(80 * HOUR_MS);
  expect((await activateWith(setup, licenseKey)).status).toBe(201);
  expect((await metricOf(setup))?.firstActivationAt).toBeNull();
  expect(await firstVerifyEvents(setup.scope.vendorId)).toHaveLength(0);
});

test("a test activation of a license not made by the setup is measured too", async () => {
  const { setup } = await withProduct();
  expect((await activateWith(setup, setup.licenseKey)).status).toBe(201);
  expect((await metricOf(setup))?.elapsedSeconds).toBe(2 * 3600);
});

class Events {
  private buffer = "";
  private readonly decoder = new TextDecoder();
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>) {
    this.reader = reader;
    open.push(reader);
  }

  async next(): Promise<{ event: string; data: string }> {
    for (;;) {
      const end = this.buffer.indexOf("\n\n");
      if (end >= 0) {
        const block = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        const lines = block.split("\n").filter((line) => !line.startsWith(":"));
        if (lines.length > 0) {
          const field = (name: string) =>
            lines.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2) ?? "";
          return { event: field("event"), data: field("data") };
        }
        continue;
      }
      const chunk = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("no event arrived in time")), WAIT_MS)),
      ]);
      if (chunk.done) {
        throw new Error("the stream ended");
      }
      this.buffer += this.decoder.decode(chunk.value, { stream: true });
    }
  }
}

async function streamOf(principal: TestPrincipal, productId: string) {
  const headers = await harness.credentialHeaders(principal);
  const response = await harness.app.request(`/v1/onboarding/first-verify/stream?product=${productId}`, { headers });
  expect(response.status).toBe(200);
  return new Events((response.body as ReadableStream<Uint8Array>).getReader());
}

test("the open screen gets the first activation by stream, and a screen opened later gets it at once", async () => {
  const { setup, principal, productId } = await withProduct();
  const { licenseKey } = (await testLicense(principal, productId)).json as TestLicenseResult;
  const waiting = await streamOf(principal, productId);
  expect((await waiting.next()).event).toBe("waiting");
  expect((await activateWith(setup, licenseKey)).status).toBe(201);
  const arrived = await waiting.next();
  expect(arrived.event).toBe("first_verify");
  expect(JSON.parse(arrived.data)).toEqual({ elapsedSeconds: 2 * 3600, source: "selfhosted" });
  const later = await streamOf(principal, productId);
  const replay = await later.next();
  expect(replay.event).toBe("first_verify");
  expect(JSON.parse(replay.data)).toEqual({ elapsedSeconds: 2 * 3600, source: "selfhosted" });
});

test("clearing test data leaves the test license of the setup empty so the step can repeat", async () => {
  const { principal, productId } = await withProduct();
  const [member] = await harness.db
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(eq(memberships.vendorId, principal.vendorId));
  await harness.db.insert(onboardingProgress).values({
    id: newId("onb_", harness.clock.now()),
    vendorId: principal.vendorId,
    productId,
    userId: member?.userId ?? "",
    step: "catalog",
  });
  const created = (await testLicense(principal, productId)).json as TestLicenseResult;
  const progressOf = async () =>
    (
      await harness.db
        .select({ testLicenseId: onboardingProgress.testLicenseId })
        .from(onboardingProgress)
        .where(eq(onboardingProgress.vendorId, principal.vendorId))
    )[0]?.testLicenseId;
  expect(await progressOf()).toBe(created.license.id);
  const memory = { remember: () => {}, recall: () => [] };
  const cleared = await harness.db.transaction(async (tx) => {
    const counts: number[] = [];
    for (const purge of purges) {
      counts.push(
        await purge.run(
          tx,
          { vendorId: principal.vendorId, productId, mode: "test", at: harness.clock.now() },
          100,
          memory,
        ),
      );
    }
    return counts;
  });
  expect(cleared).toEqual([1]);
  expect(await progressOf()).toBeNull();
});

test("a test API key, an admin and a developer read the snippet and the public keys, never a private key", async () => {
  const { principal, productId } = await withProduct();
  const apiKey: TestPrincipal = { ...principal, credential: "api_key", scopes: ["products:read"] };
  const snippet = await harness.request(apiKey, "GET", `/v1/onboarding/snippet?product=${productId}`);
  expect(snippet.status).toBe(200);
  const testKey = (snippet.json as SnippetResult).publicKeys.test;
  for (const reader of [
    apiKey,
    { ...principal, role: "admin" as const },
    { ...principal, role: "developer" as const },
  ]) {
    const keys = await harness.request(reader, "GET", `/v1/products/${productId}/public-keys`);
    expect(keys.status).toBe(200);
    const body = keys.json as { productId: string; test: { publicKey: string; kid: string } | null; live: unknown };
    expect(body.productId).toBe(productId);
    expect(body.test?.publicKey).toBe(testKey as string);
    expect(body.test?.kid).toBeString();
    expect(body.live).toBeNull();
    expect(keys.text).not.toContain("privateKey");
  }
  const withoutScope = await harness.request(
    { ...apiKey, scopes: ["licenses:read"] },
    "GET",
    `/v1/products/${productId}/public-keys`,
  );
  expect(withoutScope.status).toBe(403);
});

test("a stream whose state cannot be read releases the listener it took", async () => {
  const { principal, productId } = await withProduct();
  let listeners = 0;
  const db = new Proxy(harness.deps.db, {
    get(target, key, receiver) {
      if (key !== "select") {
        return Reflect.get(target, key, receiver);
      }
      return (fields?: Record<string, unknown>) => {
        if (fields && "elapsedSeconds" in fields) {
          throw new Error("state unavailable");
        }
        return fields ? target.select(fields as Parameters<typeof target.select>[0]) : target.select();
      };
    },
  });
  const deps: Deps = {
    ...harness.deps,
    db,
    listen: async (channel, onNotify) => {
      const unlisten = await harness.deps.listen(channel, onNotify);
      listeners += 1;
      return async () => {
        listeners -= 1;
        await unlisten();
      };
    },
  };
  const routes = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const response = await routes.request(principal, "GET", `/v1/onboarding/first-verify/stream?product=${productId}`);
  expect(response.status).toBe(500);
  expect(listeners).toBe(0);
});
