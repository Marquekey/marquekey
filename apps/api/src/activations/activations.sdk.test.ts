import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { activations } from "@marquekey/db/activations";
import { licenseDocuments, licenses } from "@marquekey/db/licenses";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeLicense, makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { hashLicenseKey } from "@marquekey/platform/secrets";
import { SECONDS } from "@marquekey/platform/time";
import { type LicenseStorage, Marquekey, MarquekeyError } from "@marquekey/sdk";
import { eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { withLicense } from "../licenses/testing/licenses.fixtures.ts";

const harness = useHarness("activations_sdk");
const realFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    harness.app.request(input instanceof Request ? input : String(input), init)) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function nextMinute() {
  harness.clock.advance(SECONDS.minute * 1000);
}

async function sdkSetup() {
  const setup = await withLicense(harness);
  const licenseKey = `mk_lic_test_${randomBytes(24).toString("base64url")}`;
  await makeLicenseKey(setup.ctx, {
    license: setup.license,
    keyHash: hashLicenseKey(licenseKey),
  });
  const storage = Marquekey.memoryStorage();
  const load = (on: LicenseStorage = storage) =>
    Marquekey.load({
      product: setup.scope.productId,
      publicKey: setup.publicKey,
      server: "http://localhost",
      storage: on,
      autoRefresh: false,
      clock: () => harness.clock.now().getTime(),
    });
  return { setup, licenseKey, storage, load };
}

async function rowsOf(licenseId: string) {
  return harness.db.select().from(activations).where(eq(activations.licenseId, licenseId));
}

test("the SDK activates, refreshes, survives a restart and deactivates against the API", async () => {
  const { setup, licenseKey, load } = await sdkSetup();
  const license = await load();
  expect(license.state).toBe("unlicensed");
  await license.activate(licenseKey);
  expect([license.state, license.serverStatus, license.has("audit"), license.limit("seats")]).toEqual([
    "valid",
    "active",
    true,
    25,
  ]);
  const [row] = await rowsOf(setup.license.id);
  expect(row?.status).toBe("active");

  nextMinute();
  license.reportUsage({ seats: 4 });
  await license.refresh();
  expect(license.state).toBe("valid");

  const restarted = await load();
  expect(restarted.state).toBe("valid");
  await restarted.activate(licenseKey);
  expect(await rowsOf(setup.license.id)).toHaveLength(1);

  nextMinute();
  await restarted.deactivate();
  expect(restarted.state).toBe("unlicensed");
  expect((await rowsOf(setup.license.id))[0]?.status).toBe("deactivated");
});

test("suspension keeps the document, revocation drops it, and a rejected key propagates the API code", async () => {
  const { setup, licenseKey, load } = await sdkSetup();
  const license = await load();
  const wrong = await license.activate("mk_lic_test_not-this-one").catch((error: unknown) => error);
  expect(wrong).toBeInstanceOf(MarquekeyError);
  expect(wrong).toMatchObject({ code: "invalid_license_key", status: 401 });
  await license.activate(licenseKey);

  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "dunning" })
    .where(eq(licenses.id, setup.license.id));
  nextMinute();
  await license.refresh();
  expect([license.state, license.serverStatus, license.serverReason]).toEqual(["valid", "suspended", "dunning"]);

  await harness.db
    .update(licenses)
    .set({ status: "revoked", suspensionReason: null, term: "perpetual", contractEndsAt: null })
    .where(eq(licenses.id, setup.license.id));
  nextMinute();
  await license.refresh();
  expect([license.state, license.serverStatus, license.has("audit")]).toEqual(["unlicensed", "revoked", false]);
  expect((await load()).state).toBe("unlicensed");
});

test("a dashboard deactivation reaches the instance as ended without a reactivation", async () => {
  const { setup, licenseKey, load } = await sdkSetup();
  const license = await load();
  await license.activate(licenseKey);
  const [row] = await rowsOf(setup.license.id);
  const lost = await harness.request(setup.owner, "POST", `/v1/activations/${row?.id}/deactivate`);
  expect(lost.status).toBe(200);
  nextMinute();
  await license.refresh();
  expect([license.state, license.serverStatus, license.serverReason]).toEqual(["valid", "ended", "deactivated"]);
  await license.activate(licenseKey);
  expect((await rowsOf(setup.license.id)).map((activation) => activation.status)).toEqual(["deactivated"]);
});

async function liveEpochs(licenseId: string) {
  return (await rowsOf(licenseId)).filter((row) => row.status !== "deactivated").map((row) => row.epoch);
}

async function copyOf(storage: LicenseStorage): Promise<LicenseStorage> {
  const copy = Marquekey.memoryStorage();
  const stored = await storage.read();
  if (stored !== null) {
    await copy.write(stored);
  }
  return copy;
}

test("restore, takeover and the reverse takeover from the superseded copy (01 5.7 and 5.12, G01)", async () => {
  const { setup, licenseKey, storage, load } = await sdkSetup();
  const original = await load();
  await original.activate(licenseKey);
  const restored = await load(await copyOf(storage));
  await restored.markRestored();
  expect(restored.state).toBe("paused");

  nextMinute();
  const conflict = await restored.refresh().catch((error: unknown) => error);
  expect(conflict).toMatchObject({ code: "takeover_required" });
  expect([restored.state, restored.serverReason]).toEqual(["paused", "epoch_conflict"]);
  await restored.confirmTakeover();
  expect(restored.state).toBe("valid");
  expect(await liveEpochs(setup.license.id)).toEqual([1]);

  nextMinute();
  await original.refresh();
  expect([original.state, original.serverStatus, original.serverReason]).toEqual([
    "unlicensed",
    "revoked",
    "superseded",
  ]);

  nextMinute();
  await original.confirmTakeover();
  expect([original.state, original.has("audit")]).toEqual(["valid", true]);
  expect(await liveEpochs(setup.license.id)).toEqual([2]);
  nextMinute();
  await restored.refresh();
  expect([restored.state, restored.serverReason]).toEqual(["unlicensed", "superseded"]);
});

test("a server restored without the activation gets it back from the stored lkh (01 5.12, N1)", async () => {
  const { setup, licenseKey, load } = await sdkSetup();
  const license = await load();
  await license.activate(licenseKey);
  await harness.db.delete(licenseDocuments).where(eq(licenseDocuments.licenseId, setup.license.id));
  await harness.db.delete(activations).where(eq(activations.licenseId, setup.license.id));
  nextMinute();
  await license.refresh();
  expect([license.state, license.serverStatus]).toEqual(["valid", "active"]);
  expect((await rowsOf(setup.license.id)).map((row) => row.status)).toEqual(["active"]);
});

test("an offline activation uploaded by the vendor installs with its req (01 5.9)", async () => {
  const { setup, licenseKey, load } = await sdkSetup();
  const license = await load();
  const request = await license.offlineRequest("activation", { key: licenseKey, qr: true });
  const uploaded = await harness.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/offline-activations`, {
    request,
  });
  expect(uploaded.status).toBe(201);
  const { bundle } = uploaded.json as { bundle: string };
  await license.installBundle(bundle);
  expect([license.state, license.has("audit")]).toEqual(["valid", true]);
  expect((await rowsOf(setup.license.id))[0]?.isOffline).toBe(true);
});

test("activate with another license of the product replaces it and deactivates the old one (01 5.12, G05)", async () => {
  const { setup, licenseKey, load } = await sdkSetup();
  const customer = await makeCustomer(setup.ctx, { name: "Initech" });
  const second = await makeLicense(setup.ctx, { plan: setup.plan, customer });
  const secondKey = `mk_lic_test_${randomBytes(24).toString("base64url")}`;
  await makeLicenseKey(setup.ctx, {
    license: second,
    keyHash: hashLicenseKey(secondKey),
  });
  const license = await load();
  await license.activate(licenseKey);
  nextMinute();
  await license.activate(secondKey);
  expect(license.state).toBe("valid");
  expect((await rowsOf(setup.license.id)).map((row) => row.status)).toEqual(["deactivated"]);
  expect((await rowsOf(second.id)).map((row) => row.status)).toEqual(["active"]);
});
