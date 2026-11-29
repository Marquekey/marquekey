import { afterEach, expect, test } from "bun:test";
import { activations, offlineRequests } from "@marquekey/db/activations";
import { airgapBatches } from "@marquekey/db/enterprise/airgap";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { instanceLicense } from "@marquekey/db/instance";
import { notificationEvents } from "@marquekey/db/notifications";
import { plans } from "@marquekey/db/plans";
import { portalOfflineUploads } from "@marquekey/db/portal";
import { productModes } from "@marquekey/db/products";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense, makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { makeVendorSetting } from "@marquekey/db/testing/settings.factory";
import { issuerCertificates } from "@marquekey/db/trust";
import { ISSUER_TYP, LICENSE_TYP } from "@marquekey/format/schemas";
import {
  createDeactivationRequest,
  createRefreshRequest,
  generateSigningKey,
  parseBundle,
  parseCompactJws,
  requestFingerprint,
} from "@marquekey/format/sign";
import { FORMAT_LIMITS, verifyBundle } from "@marquekey/format/verify";
import { SECONDS } from "@marquekey/platform/time";
import { and, count, eq } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  instanceKeyOf,
  type Licensed,
  licenseKeyHash,
  newInstance,
  newLicenseKey,
} from "../../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { eventsOf as eventRows } from "../../infra/testing/fixtures.ts";
import { runConcurrently, type TestPrincipal, type TestResponse, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { keyedLicense, offlineShop, portalCall } from "../../portal/testing/portal.fixtures.ts";
import { newBuyer } from "../../stripe-events/testing/stripe-events.fixtures.ts";

const harness = useHarness("airgap");
const random = seededRandom("airgap");
const DAY_MS = SECONDS.day * 1000;
const BIG_BATCH_TIMEOUT = 600_000;
const BIG_BATCH = 1_000;
const { licensed, now, activationRequest, rowsOf } = activationFixtures(harness);

type Issuer = Awaited<ReturnType<typeof startMarquekeyIssuer>>;
const issuers: Issuer[] = [];

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers.length = 0;
  await harness.db.delete(instanceLicense);
});

interface Entry {
  requestHash: string;
  ok: boolean;
  bundle?: string;
  code?: string;
}

interface Summary {
  id: string;
  requestCount: number;
  okCount: number;
  errorCount: number;
}

function fileOf(lines: readonly string[]) {
  return `${lines.join("\n")}\n`;
}

function upload(setup: Licensed, lines: readonly string[], app: Pick<typeof harness, "request"> = harness) {
  return app.request(setup.owner, "POST", "/v1/airgap/batches", {
    productId: setup.scope.productId,
    file: fileOf(lines),
  });
}

function entriesOf(output: string): Entry[] {
  return output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Entry);
}

async function resultOf(setup: Licensed, response: TestResponse) {
  expect(response.status).toBe(201);
  const summary = response.json as Summary;
  const result = await harness.request(setup.owner, "GET", `/v1/airgap/batches/${summary.id}/result`);
  expect(result.status).toBe(200);
  return { summary, entries: entriesOf(result.text) };
}

async function activationLines(setup: Licensed, count: number) {
  const instances = await Promise.all(Array.from({ length: count }, () => newInstance()));
  const requests = await Promise.all(instances.map((instance) => activationRequest(setup, instance)));
  return { instances, tokens: requests.map((request) => request.token) };
}

function refreshToken(setup: Licensed, instance: Instance, epoch = 0) {
  return createRefreshRequest({
    key: instanceKeyOf(instance),
    product: setup.scope.productId,
    sub: setup.license.id,
    epoch,
    now: now(),
  });
}

function leafOf(bundle: string) {
  return parseCompactJws(parseBundle(bundle, LICENSE_TYP).leaf, LICENSE_TYP).payload as { iat: number; exp: number };
}

function certificateOf(bundle: string) {
  return parseCompactJws(parseBundle(bundle, LICENSE_TYP).certificate, ISSUER_TYP).payload as {
    exp: number;
    mdl: number;
  };
}

function setting(setup: Licensed, key: string, value: number) {
  return makeVendorSetting(setup.ctx, { key, value });
}

async function certificatesOf(setup: Licensed) {
  const [row] = await harness.db
    .select({ total: count() })
    .from(issuerCertificates)
    .where(eq(issuerCertificates.vendorId, setup.scope.vendorId));
  return row?.total ?? 0;
}

async function expiringNotices(setup: Licensed) {
  return harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(eq(notificationEvents.vendorId, setup.scope.vendorId), eq(notificationEvents.type, "certificate.expiring")),
    );
}

async function offlineDocument(setup: Licensed, instance?: Instance) {
  const request = await activationRequest(setup, instance ?? (await newInstance()));
  const response = await harness.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/offline-activations`, {
    request: request.token,
  });
  expect(response.status).toBeLessThan(300);
  return (response.json as { bundle: string }).bundle;
}

async function lockedApp() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  return harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
}

test(
  "a batch of 1,000 with 3 invalid gives 997 bundles and 3 errors with their code",
  async () => {
    const setup = await licensed({ plan: { maxActivations: BIG_BATCH } });
    const { tokens, instances } = await activationLines(setup, BIG_BATCH - 3);
    const expired = await activationRequest(setup, await newInstance(), { iat: now() - 8 * SECONDS.day });
    const otherKey = await activationRequest(setup, await newInstance(), { licenseKey: "mk_lic_test_nobody" });
    const lines = [...tokens];
    lines.splice(10, 0, "not-a-request");
    lines.splice(500, 0, expired.token);
    lines.push(otherKey.token);
    const { summary, entries } = await resultOf(setup, await upload(setup, lines));
    expect(summary).toMatchObject({ requestCount: BIG_BATCH, okCount: BIG_BATCH - 3, errorCount: 3 });
    expect(entries).toHaveLength(BIG_BATCH);
    expect(entries.filter((entry) => entry.ok && entry.bundle)).toHaveLength(BIG_BATCH - 3);
    expect(entries.filter((entry) => !entry.ok).map((entry) => entry.code)).toEqual([
      "invalid_request",
      "invalid_request",
      "license_mismatch",
    ]);
    expect(entries[10]?.ok).toBe(false);
    expect(entries[0]?.bundle).toBeString();
    const verified = await verifyBundle(entries[0]?.bundle ?? "", {
      product: setup.scope.productId,
      roots: [setup.publicKey],
      instance: instances[0]?.jkt,
      now: now(),
    });
    expect(verified.state.result).toBe("valid");
    expect(await rowsOf(setup)).toHaveLength(BIG_BATCH - 3);
    const [stored] = await harness.db.select().from(airgapBatches).where(eq(airgapBatches.id, summary.id));
    expect(stored).toMatchObject({ direction: "in", okCount: BIG_BATCH - 3, errorCount: 3 });
    expect(JSON.stringify(stored)).not.toContain(tokens[0] ?? "missing");
    const [event] = await eventRows(harness, setup.scope.vendorId, "airgap.batch_processed");
    expect(event?.data).toMatchObject({ batchId: summary.id, requestCount: BIG_BATCH, okCount: BIG_BATCH - 3 });
  },
  BIG_BATCH_TIMEOUT,
);

test("a request repeated in the batch is processed once, and a batch uploaded again is answered as replayed", async () => {
  const setup = await licensed({ plan: { maxActivations: 5 } });
  const { tokens } = await activationLines(setup, 2);
  const [first = "", second = ""] = tokens;
  const lines = [first, JSON.stringify(first), second, JSON.stringify({ request: first })];
  const { summary, entries } = await resultOf(setup, await upload(setup, lines));
  expect(summary).toMatchObject({ requestCount: 2, okCount: 2, errorCount: 0 });
  expect(new Set(entries.map((entry) => entry.requestHash)).size).toBe(2);
  expect(await rowsOf(setup)).toHaveLength(2);
  const uploads = await harness.db
    .select()
    .from(offlineRequests)
    .where(eq(offlineRequests.vendorId, setup.scope.vendorId));
  expect(uploads.map((row) => row.requestHash).sort()).toEqual(entries.map((entry) => entry.requestHash).sort());
  const again = await resultOf(setup, await upload(setup, lines));
  expect(again.entries.map((entry) => entry.code)).toEqual(["replayed_request", "replayed_request"]);
});

test("a batch mixes activations, renewals and deactivations in the order of the file", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const instance = await newInstance();
  await offlineDocument(setup, instance);
  const fresh = await newInstance();
  const lines = [
    (await activationRequest(setup, fresh)).token,
    (await refreshToken(setup, instance)).token,
    (
      await createDeactivationRequest({
        key: instanceKeyOf(instance),
        product: setup.scope.productId,
        sub: setup.license.id,
        epoch: 0,
        now: now(),
      })
    ).token,
    (await refreshToken(setup, instance, 1)).token,
  ];
  const { entries } = await resultOf(setup, await upload(setup, lines));
  expect(entries.map((entry) => [entry.ok, entry.bundle !== undefined, entry.code])).toEqual([
    [true, true, undefined],
    [true, true, undefined],
    [true, false, undefined],
    [false, false, "no_bundle"],
  ]);
  const rows = await rowsOf(setup);
  expect(rows.find((row) => row.instanceJkt === instance.jkt)?.status).toBe("deactivated");
});

test("a floating plan needs a borrow on each line, with the rules of a single request", async () => {
  const setup = await licensed({ plan: { licensingModel: "floating", maxActivations: 2 } });
  const { tokens } = await activationLines(setup, 2);
  const [plain = "", borrowed = ""] = tokens;
  const seconds = 3_600;
  const { entries } = await resultOf(
    setup,
    await upload(setup, [plain, JSON.stringify({ request: borrowed, borrowSeconds: seconds })]),
  );
  expect(entries[0]).toMatchObject({ ok: false, code: "floating_offline_requires_borrow" });
  expect(entries[1]?.ok).toBe(true);
  const leaf = leafOf(entries[1]?.bundle ?? "");
  expect(leaf.exp - leaf.iat).toBe(seconds);
  expect(await rowsOf(setup)).toHaveLength(1);
});

test("a malformed line or a bad borrow answers its own error and an empty file is refused", async () => {
  const setup = await licensed();
  const { tokens } = await activationLines(setup, 1);
  const { entries } = await resultOf(
    setup,
    await upload(setup, ['{"request":1}', JSON.stringify({ request: tokens[0], borrowSeconds: -1 }), "a.b.c"]),
  );
  expect(entries.map((entry) => entry.code)).toEqual(["invalid_request", "invalid_request", "invalid_request"]);
  const empty = await harness.request(setup.owner, "POST", "/v1/airgap/batches", {
    productId: setup.scope.productId,
    file: "\n\n",
  });
  expect(empty.json).toMatchObject({ code: "invalid_request" });
});

test("a line carries a request of the largest JWS of the format inside its JSON envelope, and one byte more is not read", async () => {
  const setup = await licensed();
  const header = Buffer.from(JSON.stringify({ alg: "mldsa65-ed25519", typ: "x" })).toString("base64url");
  const largest = `${header}.${"A".repeat(FORMAT_LIMITS.jwsBytes - header.length - 2)}.`;
  const lines = [largest, `${largest}A`].map((request) => JSON.stringify({ request, borrowSeconds: 3_600 }));
  const { entries } = await resultOf(setup, await upload(setup, lines));
  const hashOf = async (text: string) => Buffer.from(await requestFingerprint(text), "base64url").toString("hex");
  expect(entries.map((entry) => [entry.requestHash, entry.code])).toEqual([
    [await hashOf(largest), "invalid_request"],
    [await hashOf(lines[1] ?? ""), "invalid_request"],
  ]);
});

test("more requests than the setting stop the batch with batch_too_large and process nothing", async () => {
  const setup = await licensed({ plan: { maxActivations: 20 } });
  await setting(setup, "airgapped.batchMaxRequests", 10);
  const { tokens } = await activationLines(setup, 11);
  const response = await upload(setup, tokens);
  expect(response.status).toBe(413);
  expect(response.json).toMatchObject({ code: "batch_too_large" });
  expect(await rowsOf(setup)).toHaveLength(0);
  expect(await harness.db.select().from(airgapBatches).where(eq(airgapBatches.vendorId, setup.scope.vendorId))).toEqual(
    [],
  );
});

test("a batch may be larger than the body limit of other routes", async () => {
  const setup = await licensed();
  const line = `{"request":"${"x".repeat(1024)}"}`;
  const file = Array.from({ length: 400 }, (_, index) => `${line}${" ".repeat(index % 2)}`).join("\n");
  const response = await harness.request(setup.owner, "POST", "/v1/airgap/batches", {
    productId: setup.scope.productId,
    file,
  });
  expect(response.status).toBe(201);
  expect(response.json).toMatchObject({ requestCount: 1, errorCount: 1 });
});

test("airgapped.batchMaxBytes bounds the body of both batch routes", async () => {
  const setup = await licensed();
  const limit = 1024 * 1024;
  await harness.db
    .insert(instanceSettings)
    .values({ key: "airgapped.batchMaxBytes", value: limit })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: limit } });
  try {
    const fileOfSize = (bytes: number) =>
      "x".repeat(bytes - JSON.stringify({ productId: setup.scope.productId, file: "" }).length);
    const over = await harness.request(setup.owner, "POST", "/v1/airgap/batches", {
      productId: setup.scope.productId,
      file: fileOfSize(limit + 1),
    });
    expect([over.status, (over.json as { code: string }).code]).toEqual([413, "payload_too_large"]);
    const portal = await harness.request(
      setup.owner,
      "POST",
      "/v1/portal/licenses/lic_01JB7P9K2AQ3XWZ4Y5V6T7S8R9/offline/batches",
      {
        file: "x".repeat(limit),
      },
    );
    expect([portal.status, (portal.json as { code: string }).code]).toEqual([413, "payload_too_large"]);
    const under = await harness.request(setup.owner, "POST", "/v1/airgap/batches", {
      productId: setup.scope.productId,
      file: fileOfSize(limit),
    });
    expect(under.status).not.toBe(413);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "airgapped.batchMaxBytes"));
  }
});

test("without activations.airgapped a batch keeps renewals and deactivations and answers new activations by line", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const instance = await newInstance();
  await offlineDocument(setup, instance);
  const app = await lockedApp();
  const lines = [
    (await activationRequest(setup, await newInstance())).token,
    (await refreshToken(setup, instance)).token,
  ];
  const response = await upload(setup, lines, app);
  expect(response.status).toBe(201);
  const { entries } = await resultOf(setup, response);
  expect(entries[0]).toMatchObject({ ok: false, code: "feature_not_licensed" });
  expect(entries[1]?.ok).toBe(true);
  expect(await rowsOf(setup)).toHaveLength(1);
});

test("the result and the list only show batches of the vendor, the mode and the products of the credential", async () => {
  const setup = await licensed();
  const other = await licensed();
  const { summary } = await resultOf(setup, await upload(setup, ["nothing"]));
  expect((await harness.request(other.owner, "GET", `/v1/airgap/batches/${summary.id}/result`)).status).toBe(404);
  const live: TestPrincipal = { ...setup.owner, mode: "live" };
  expect((await harness.request(live, "GET", `/v1/airgap/batches/${summary.id}/result`)).status).toBe(404);
  const mine = await harness.request(setup.owner, "GET", `/v1/airgap/batches?productId=${setup.scope.productId}`);
  expect((mine.json as { data: Summary[] }).data.map((row) => row.id)).toEqual([summary.id]);
  expect((mine.json as { data: object[] }).data[0]).not.toHaveProperty("result");
  const foreign = await harness.request(other.owner, "POST", "/v1/airgap/batches", {
    productId: setup.scope.productId,
    file: "x\n",
  });
  expect(foreign.status).toBe(404);
});

test("a request of another product answers by line and leaves the license of this one alone", async () => {
  const setup = await licensed();
  const other = await licensed();
  const { tokens } = await activationLines(other, 1);
  const { entries } = await resultOf(setup, await upload(setup, tokens));
  expect(entries[0]?.ok).toBe(false);
  expect(await rowsOf(other)).toHaveLength(0);
});

test("a batch of the vendor and a relay never reach a license of a reseller", async () => {
  const setup = await licensed();
  const ctx = createFixtureContext(harness.sql, {
    seed: "airgap:reseller-license",
    tenant: { ...setup.scope, resellerId: "rsl_01JB7QRESE11ER0000000002" },
  });
  await makeReseller(ctx);
  const license = await makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
  const licenseKey = newLicenseKey();
  await makeLicenseKey(ctx, { license, keyHash: licenseKeyHash(licenseKey) });
  const instance = await newInstance();
  const ofReseller = { ...setup, licenseKey, license: { ...setup.license, id: license.id } } as Licensed;
  const lines = [
    (await activationRequest(ofReseller, await newInstance())).token,
    (await refreshToken(ofReseller, instance)).token,
    (
      await createDeactivationRequest({
        key: instanceKeyOf(instance),
        product: setup.scope.productId,
        sub: license.id,
        epoch: 0,
        now: now(),
      })
    ).token,
  ];
  const { entries } = await resultOf(setup, await upload(setup, lines));
  expect(entries.map((entry) => [entry.ok, entry.code])).toEqual([
    [false, "license_mismatch"],
    [false, "license_mismatch"],
    [false, "license_mismatch"],
  ]);
  expect(await harness.db.select().from(activations).where(eq(activations.licenseId, license.id))).toHaveLength(0);
  const relay = await harness.request(setup.owner, "POST", "/v1/relays", {
    productId: setup.scope.productId,
    name: "Plant",
    publicKey: (await generateSigningKey()).publicKey,
    licenseIds: [license.id],
  });
  expect(relay.status).toBe(404);
});

test("a batch works inside an environment", async () => {
  const owner = harness.principal({ mode: "test" });
  const product = await harness.request(owner, "POST", "/v1/products", { slug: "airgap-env", name: "Air-gapped" });
  const productId = (product.json as { id: string }).id;
  const created = await harness.request(owner, "POST", "/v1/environments", {
    productId,
    slug: "staging",
    name: "staging",
    color: "#7c3aed",
  });
  expect(created.status).toBe(201);
  const inStaging = { ...owner, mode: "e_staging" } as TestPrincipal;
  const customer = await harness.request(inStaging, "POST", "/v1/customers", { name: "Globex" });
  const plan = await harness.request(inStaging, "POST", "/v1/plans", { productId, slug: "pro", name: "Pro" });
  const license = await harness.request(inStaging, "POST", "/v1/licenses", {
    customerId: (customer.json as { id: string }).id,
    planId: (plan.json as { id: string }).id,
    contractEndsAt: new Date(harness.clock.now().getTime() + 90 * DAY_MS).toISOString(),
  });
  expect(license.status).toBe(201);
  const { licenseKey } = license.json as { licenseKey: string };
  const instance = await newInstance();
  const request = await activationRequest({ scope: { productId } } as Licensed, instance, { licenseKey, mode: "test" });
  const response = await harness.request(inStaging, "POST", "/v1/airgap/batches", {
    productId,
    file: fileOf([request.token]),
  });
  expect(response.status).toBe(201);
  const summary = response.json as Summary;
  expect(summary).toMatchObject({ okCount: 1, errorCount: 0 });
  const result = await harness.request(inStaging, "GET", `/v1/airgap/batches/${summary.id}/result`);
  expect(entriesOf(result.text)[0]?.ok).toBe(true);
  expect((await harness.request(owner, "GET", `/v1/airgap/batches/${summary.id}/result`)).status).toBe(404);
});

test("the portal takes a batch for a license of the manager, records each upload and answers the file", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license, licenseKey } = await keyedLicense(harness, s, who);
  await harness.db.update(plans).set({ maxActivations: 5 }).where(eq(plans.id, s.planId));
  const setup = { scope: { productId: s.productId }, licenseKey } as Licensed;
  const { tokens } = await activationLines(setup, 2);
  const stranger = await activationRequest(setup, await newInstance(), { licenseKey: "mk_lic_test_stranger" });
  const call = portalCall(harness, s, who);
  const path = `/v1/portal/licenses/${license.id}/offline/batches`;
  const response = await call("POST", path, { file: fileOf([...tokens, stranger.token]) });
  expect(response.status).toBe(200);
  const answer = response.json as Summary & { output: string };
  expect(answer).toMatchObject({ requestCount: 3, okCount: 2, errorCount: 1 });
  expect(entriesOf(answer.output).map((entry) => entry.code)).toEqual([undefined, undefined, "license_mismatch"]);
  const uploads = await harness.db
    .select()
    .from(portalOfflineUploads)
    .where(eq(portalOfflineUploads.storeCustomerId, who.id));
  expect(uploads).toHaveLength(2);
  await harness.db
    .update(storeSettings)
    .set({ portalOfflineEnabled: false })
    .where(eq(storeSettings.productId, s.productId));
  const off = await call("POST", path, { file: fileOf(tokens) });
  expect(off.json).toMatchObject({ code: "portal_disabled" });
});

test("the portal batch passes the borrow of each line on a floating plan", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license, licenseKey } = await keyedLicense(harness, s, who);
  await harness.db.update(plans).set({ maxActivations: 5, licensingModel: "floating" }).where(eq(plans.id, s.planId));
  const setup = { scope: { productId: s.productId }, licenseKey } as Licensed;
  const { tokens } = await activationLines(setup, 3);
  const [borrowed = "", plain = "", tooLong = ""] = tokens;
  const seconds = 3_600;
  const response = await portalCall(harness, s, who)("POST", `/v1/portal/licenses/${license.id}/offline/batches`, {
    file: fileOf([
      JSON.stringify({ request: borrowed, borrowSeconds: seconds }),
      plain,
      JSON.stringify({ request: tooLong, borrowSeconds: 2_592_000 }),
    ]),
  });
  expect(response.status).toBe(200);
  const entries = entriesOf((response.json as { output: string }).output);
  expect(entries.map((entry) => entry.code)).toEqual([
    undefined,
    "floating_offline_requires_borrow",
    "borrow_too_long",
  ]);
  const leaf = leafOf(entries[0]?.bundle ?? "");
  expect(leaf.exp - leaf.iat).toBe(seconds);
  const leases = await harness.db.select().from(floatingLeases).where(eq(floatingLeases.licenseId, license.id));
  expect(leases.map((lease) => lease.kind)).toEqual(["borrow"]);
});

test("past portal.offlineUploadsPerCustomerPerHour the portal answers rate_limited to batches and single uploads", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license, licenseKey } = await keyedLicense(harness, s, who);
  await harness.db.update(plans).set({ maxActivations: 5 }).where(eq(plans.id, s.planId));
  const setup = { scope: { productId: s.productId }, licenseKey } as Licensed;
  const { tokens } = await activationLines(setup, 3);
  const [first = "", second = "", third = ""] = tokens;
  const call = portalCall(harness, s, who);
  const batches = `/v1/portal/licenses/${license.id}/offline/batches`;
  await harness.db.insert(instanceSettings).values({ key: "portal.offlineUploadsPerCustomerPerHour", value: 2 });
  try {
    expect((await call("POST", batches, { file: fileOf([first]) })).status).toBe(200);
    expect((await call("POST", `/v1/portal/licenses/${license.id}/offline`, { request: second })).status).toBe(200);
    const limited = await call("POST", batches, { file: fileOf([third]) });
    expect([limited.status, (limited.json as { code: string }).code]).toEqual([429, "rate_limited"]);
    const single = await call("POST", `/v1/portal/licenses/${license.id}/offline`, { request: third });
    expect(single.status).toBe(429);
    const uploads = await harness.db
      .select()
      .from(portalOfflineUploads)
      .where(eq(portalOfflineUploads.storeCustomerId, who.id));
    expect(uploads).toHaveLength(2);
  } finally {
    await harness.db
      .delete(instanceSettings)
      .where(eq(instanceSettings.key, "portal.offlineUploadsPerCustomerPerHour"));
  }
});

test("a 365 day offline document signed with a certificate 100 days from expiry comes out whole with a new certificate", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 365 * SECONDS.day } });
  harness.clock.advance(265 * DAY_MS);
  const before = await certificatesOf(setup);
  const instance = await newInstance();
  const bundle = await offlineDocument(setup, instance);
  const leaf = leafOf(bundle);
  expect(leaf.exp - leaf.iat).toBe(365 * SECONDS.day);
  expect(certificateOf(bundle).exp).toBeGreaterThanOrEqual(leaf.exp);
  expect(await certificatesOf(setup)).toBe(before + 1);
  const verified = await verifyBundle(bundle, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    instance: instance.jkt,
    now: now(),
  });
  expect(verified.state.result).toBe("valid");
  expect(await eventRows(harness, setup.scope.vendorId, "issuer.certificate_installed")).not.toHaveLength(0);
  expect(await expiringNotices(setup)).toHaveLength(0);
});

test("a batch of long documents renews the certificate once", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 300 * SECONDS.day, maxActivations: 5 } });
  harness.clock.advance(265 * DAY_MS);
  const before = await certificatesOf(setup);
  const { tokens } = await activationLines(setup, 3);
  const { entries } = await resultOf(setup, await upload(setup, tokens));
  expect(entries.filter((entry) => entry.ok)).toHaveLength(3);
  for (const entry of entries) {
    const leaf = leafOf(entry.bundle ?? "");
    expect(leaf.exp - leaf.iat).toBe(300 * SECONDS.day);
  }
  expect(await certificatesOf(setup)).toBe(before + 1);
});

test("concurrent long documents renew the certificate once", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 300 * SECONDS.day, maxActivations: 8 } });
  harness.clock.advance(265 * DAY_MS);
  const before = await certificatesOf(setup);
  const { tokens } = await activationLines(setup, 8);
  const settled = await runConcurrently(8, (index) =>
    harness.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/offline-activations`, {
      request: tokens[index],
    }),
  );
  const statuses = settled.map((result) => (result.status === "fulfilled" ? result.value.status : 0));
  expect(statuses.filter((status) => status === 201)).toHaveLength(8);
  expect(await certificatesOf(setup)).toBe(before + 1);
});

test("the certificate is renewed ahead once a day: the next document comes out bounded and the owner is warned", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 150 * SECONDS.day, maxActivations: 5 } });
  await setting(setup, "issuer.certificateDays", 200);
  harness.clock.advance(265 * DAY_MS);
  const first = await offlineDocument(setup);
  const firstLeaf = leafOf(first);
  expect(firstLeaf.exp - firstLeaf.iat).toBe(150 * SECONDS.day);
  const renewedExp = certificateOf(first).exp;
  await harness.db
    .update(plans)
    .set({ offlineDocumentSeconds: 300 * SECONDS.day })
    .where(eq(plans.id, setup.plan.id));
  await harness.db
    .update(vendorSettings)
    .set({ value: 400 })
    .where(and(eq(vendorSettings.vendorId, setup.scope.vendorId), eq(vendorSettings.key, "issuer.certificateDays")));
  const before = await certificatesOf(setup);
  const second = await offlineDocument(setup);
  expect(leafOf(second).exp).toBe(renewedExp);
  expect(await certificatesOf(setup)).toBe(before);
  expect(await expiringNotices(setup)).toHaveLength(1);
});

test("a renewal that would not cover the document does not happen: the document is bounded by the certificate", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 365 * SECONDS.day } });
  await setting(setup, "issuer.certificateDays", 200);
  harness.clock.advance(265 * DAY_MS);
  const before = await certificatesOf(setup);
  const bundle = await offlineDocument(setup);
  expect(leafOf(bundle).exp).toBe(certificateOf(bundle).exp);
  expect(await certificatesOf(setup)).toBe(before);
  expect(await expiringNotices(setup)).toHaveLength(1);
});

test("in chain mode the server cannot renew: the document is bounded and the owner is warned", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 365 * SECONDS.day } });
  await harness.db
    .update(productModes)
    .set({ trustMode: "chain" })
    .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
  harness.clock.advance(265 * DAY_MS);
  const bundle = await offlineDocument(setup);
  const leaf = leafOf(bundle);
  expect(leaf.exp).toBe(certificateOf(bundle).exp);
  expect(leaf.exp - leaf.iat).toBeLessThan(101 * SECONDS.day);
  expect(await expiringNotices(setup)).toHaveLength(1);
});

test("the life of an offline document stops at mdl of the certificate, also when the plan asks for more", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 500 * SECONDS.day } });
  await setting(setup, "issuer.certificateDays", 700);
  harness.clock.advance(2 * DAY_MS);
  const bundle = await offlineDocument(setup);
  const leaf = leafOf(bundle);
  expect(certificateOf(bundle).mdl).toBe(400 * SECONDS.day);
  expect(leaf.exp - leaf.iat).toBe(400 * SECONDS.day);
});

test("activations.airgapped lets the document pass issuer.maxDocumentDays up to airgapped.documentMaxSeconds", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 500 * SECONDS.day } });
  await setting(setup, "issuer.certificateDays", 700);
  await setting(setup, "airgapped.documentMaxSeconds", 450 * SECONDS.day);
  harness.clock.advance(2 * DAY_MS);
  const bundle = await offlineDocument(setup);
  const leaf = leafOf(bundle);
  expect(certificateOf(bundle).mdl).toBe(450 * SECONDS.day);
  expect(leaf.exp - leaf.iat).toBe(450 * SECONDS.day);
});

test("without activations.airgapped the document is cut to issuer.maxDocumentDays", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 500 * SECONDS.day } });
  await setting(setup, "issuer.maxDocumentDays", 100);
  await setting(setup, "airgapped.documentMaxSeconds", 450 * SECONDS.day);
  const app = await lockedApp();
  const request = await activationRequest(setup, await newInstance());
  const response = await app.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/offline-activations`, {
    request: request.token,
  });
  expect(response.status).toBe(201);
  const leaf = leafOf((response.json as { bundle: string }).bundle);
  expect(leaf.exp - leaf.iat).toBe(100 * SECONDS.day);
});

test("an online document does not touch the certificate", async () => {
  const setup = await licensed({ plan: { documentSeconds: 200 * SECONDS.day } });
  harness.clock.advance(265 * DAY_MS);
  const before = await certificatesOf(setup);
  const { tokens } = await activationLines(setup, 1);
  const response = await harness.request(null, "POST", "/v1/instance/activate", { request: tokens[0] });
  expect(response.status).toBe(201);
  expect(await certificatesOf(setup)).toBe(before);
  const [row] = await harness.db.select().from(activations).where(eq(activations.licenseId, setup.license.id));
  expect(row?.isOffline).toBe(false);
});

test("the plan shows the offline life it will really get", async () => {
  const setup = await licensed({ plan: { offlineDocumentSeconds: 500 * SECONDS.day } });
  const life = async () =>
    (await harness.request(setup.owner, "GET", `/v1/plans/${setup.plan.id}/offline-life`)).json as {
      effectiveSeconds: number;
      boundedBy: string | null;
      renewsCertificate: boolean;
    };
  expect(await life()).toMatchObject({ effectiveSeconds: 365 * SECONDS.day, boundedBy: "certificate" });
  await harness.db
    .update(plans)
    .set({ offlineDocumentSeconds: 365 * SECONDS.day })
    .where(eq(plans.id, setup.plan.id));
  harness.clock.advance(265 * DAY_MS);
  expect(await life()).toMatchObject({
    effectiveSeconds: 365 * SECONDS.day,
    boundedBy: null,
    renewsCertificate: true,
  });
  await harness.db
    .update(productModes)
    .set({ trustMode: "chain" })
    .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
  expect(await life()).toMatchObject({
    effectiveSeconds: 100 * SECONDS.day,
    boundedBy: "certificate",
    renewsCertificate: false,
  });
  await harness.db
    .update(plans)
    .set({ offlineDocumentSeconds: 50 * SECONDS.day })
    .where(eq(plans.id, setup.plan.id));
  expect(await life()).toMatchObject({ effectiveSeconds: 50 * SECONDS.day, boundedBy: null });
});
