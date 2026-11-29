import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { plans } from "@marquekey/db/plans";
import { makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { makeProductFeature, makeProductLimit } from "@marquekey/db/testing/products.factory";
import { hashLicenseKey } from "@marquekey/platform/secrets";
import { SECONDS } from "@marquekey/platform/time";
import { Marquekey } from "@marquekey/sdk";
import { and, eq } from "drizzle-orm";
import { documentOverflow } from "../infra/document-fit.ts";
import { useHarness } from "../infra/testing.ts";
import { type LicenseSetup, withLicense } from "./testing/licenses.fixtures.ts";

const harness = useHarness("license_fit");
const realFetch = globalThis.fetch;
const MINUTE = SECONDS.minute * 1000;
const DAY = SECONDS.day * 1000;

beforeEach(() => {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    harness.app.request(input instanceof Request ? input : String(input), init)) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function activated(setup: LicenseSetup) {
  const licenseKey = `mk_lic_test_${randomBytes(24).toString("base64url")}`;
  await makeLicenseKey(setup.ctx, { license: setup.license, keyHash: hashLicenseKey(licenseKey) });
  const license = await Marquekey.load({
    product: setup.scope.productId,
    publicKey: setup.publicKey,
    server: "http://localhost",
    storage: Marquekey.memoryStorage(),
    autoRefresh: false,
    clock: () => harness.clock.now().getTime(),
    onWarning: () => undefined,
  });
  await license.activate(licenseKey);
  return license;
}

async function refreshed(license: Awaited<ReturnType<typeof activated>>) {
  return license.refresh().then(
    () => "ok",
    (error: { code?: string; status?: number }) => `${error.code}:${error.status}`,
  );
}

const BASE = {
  planFeatures: [],
  wildcard: true,
  sellable: [],
  planLimits: [],
  ceilingLimits: [],
  planMeta: null,
};

test("documentOverflow counts the wildcard with its overrides, the signed limits and the merged meta", () => {
  const keys = (prefix: string, size: number) => Array.from({ length: size }, (_, index) => `${prefix}${index}`);
  expect(documentOverflow({ ...BASE, sellable: keys("f", 256) })).toBeNull();
  expect(documentOverflow({ ...BASE, sellable: keys("f", 257) })).toBe("features");
  expect(documentOverflow({ ...BASE, sellable: keys("f", 256), featuresAdd: ["extra"] })).toBe("features");
  expect(documentOverflow({ ...BASE, sellable: keys("f", 257), featuresRemove: ["f0"] })).toBeNull();
  expect(documentOverflow({ ...BASE, wildcard: false, sellable: keys("f", 300) })).toBeNull();
  expect(
    documentOverflow({
      ...BASE,
      planLimits: keys("l", 40),
      overrideLimits: keys("o", 20),
      ceilingLimits: keys("c", 5),
    }),
  ).toBe("limits");
  expect(documentOverflow({ ...BASE, planLimits: keys("l", 60), ceilingLimits: keys("l", 64) })).toBeNull();
  const half = { a: "x".repeat(2_040) };
  expect(documentOverflow({ ...BASE, planMeta: half, licenseMeta: { b: "y".repeat(2_040) } })).toBeNull();
  expect(documentOverflow({ ...BASE, planMeta: half, licenseMeta: { b: "y".repeat(2_045) } })).toBe("meta");
});

test("T2-005: a plan edit that pushes the merged meta past 4 KiB is rejected and its licenses keep renewing", async () => {
  const setup = await withLicense(harness, { license: { metadata: { notes: "l".repeat(2_500) } } });
  await makeProductLimit(setup.ctx, { key: "seats" });
  const license = await activated(setup);
  const patched = await harness.request(setup.owner, "PATCH", `/v1/plans/${setup.plan.id}`, {
    metadata: { terms: "p".repeat(2_500) },
  });
  expect(patched.status).toBe(422);
  expect(patched.json).toMatchObject({ code: "document_too_large", reason: "meta", licenseIds: [setup.license.id] });
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, setup.plan.id));
  expect(plan?.metadata ?? null).toBeNull();
  harness.clock.advance(MINUTE);
  expect(await refreshed(license)).toBe("ok");
  harness.clock.advance(45 * DAY);
  expect(await refreshed(license)).toBe("ok");
  expect([license.state, license.serverStatus]).toEqual(["valid", "active"]);
});

test("T2-005b: a wildcard plan stops the sellable catalog at 256 features and its licenses keep renewing", async () => {
  const setup = await withLicense(harness);
  const license = await activated(setup);
  const statuses: number[] = [];
  for (let index = 0; index < 256; index += 1) {
    const created = await harness.request(setup.owner, "POST", `/v1/products/${setup.scope.productId}/features`, {
      code: `module${index}`,
    });
    statuses.push(created.status);
  }
  expect([...new Set(statuses)]).toEqual([201, 422]);
  const rejected = await harness.request(setup.owner, "POST", `/v1/products/${setup.scope.productId}/features`, {
    code: "module999",
  });
  expect(rejected.status).toBe(422);
  expect(rejected.json).toMatchObject({
    code: "document_too_large",
    reason: "features",
    licenseIds: [setup.license.id],
  });
  const hidden = await harness.request(setup.owner, "POST", `/v1/products/${setup.scope.productId}/features`, {
    code: "internal999",
    sellable: false,
  });
  expect(hidden.status).toBe(201);
  const shown = await harness.request(setup.owner, "PATCH", `/v1/features/${(hidden.json as { id: string }).id}`, {
    sellable: true,
  });
  expect(shown.json).toMatchObject({ code: "document_too_large" });
  harness.clock.advance(MINUTE);
  expect(await refreshed(license)).toBe("ok");
  harness.clock.advance(45 * DAY);
  expect(await refreshed(license)).toBe("ok");
  expect([license.state, license.serverStatus]).toEqual(["valid", "active"]);
}, 300_000);

test("a license override that adds features past 256 with the wildcard is rejected", async () => {
  const setup = await withLicense(harness);
  for (let index = 0; index < 254; index += 1) {
    await makeProductFeature(setup.ctx, { key: `module${index}` });
  }
  for (let index = 0; index < 3; index += 1) {
    await makeProductFeature(setup.ctx, { key: `hidden${index}`, sellable: false });
  }
  const patched = await harness.request(setup.owner, "PATCH", `/v1/licenses/${setup.license.id}`, {
    overrides: { featuresAdd: ["hidden0", "hidden1"] },
  });
  expect(patched.status).toBe(422);
  expect(patched.json).toMatchObject({ code: "document_too_large", reason: "features" });
  const fits = await harness.request(setup.owner, "PATCH", `/v1/licenses/${setup.license.id}`, {
    overrides: { featuresAdd: ["hidden0", "hidden1"], featuresRemove: ["module0", "module1"] },
  });
  expect(fits.status).toBe(200);
});

test("a product without a wildcard plan may sell more than 256 features", async () => {
  const setup = await withLicense(harness);
  await makeProductLimit(setup.ctx, { key: "seats" });
  const narrowed = await harness.request(setup.owner, "PATCH", `/v1/plans/${setup.plan.id}`, {
    wildcard: false,
    features: ["audit"],
  });
  expect(narrowed.status).toBe(200);
  for (let index = 0; index < 256; index += 1) {
    await makeProductFeature(setup.ctx, { key: `module${index}` });
  }
  const created = await harness.request(setup.owner, "POST", `/v1/products/${setup.scope.productId}/features`, {
    code: "module999",
  });
  expect(created.status).toBe(201);
  const wildcard = await harness.request(setup.owner, "PATCH", `/v1/plans/${setup.plan.id}`, { wildcard: true });
  expect(wildcard.json).toMatchObject({ code: "document_too_large", reason: "features" });
});

test("terms that still reach the signer out of shape answer 503 with one event and one notice, not a 500", async () => {
  const setup = await withLicense(harness);
  const license = await activated(setup);
  await harness.db
    .update(licenses)
    .set({ metadata: { notes: "n".repeat(4_200) }, revision: 2 })
    .where(eq(licenses.id, setup.license.id));
  harness.clock.advance(MINUTE);
  expect(await refreshed(license)).toBe("issuer_unavailable:503");
  harness.clock.advance(MINUTE);
  expect(await refreshed(license)).toBe("issuer_unavailable:503");
  expect(license.state).toBe("valid");
  const rejected = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "license.document_rejected")));
  expect(rejected.map((event) => event.data)).toEqual([
    { licenseId: setup.license.id, cause: "too_large", resellerId: null, issuerKid: setup.activeKid },
  ]);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(
        eq(notificationEvents.vendorId, setup.scope.vendorId),
        eq(notificationEvents.type, "license.document_rejected"),
      ),
    );
  expect(notices).toHaveLength(1);
});
