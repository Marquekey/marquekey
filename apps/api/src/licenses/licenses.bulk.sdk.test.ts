import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { planEntitlements } from "@marquekey/db/plans";
import { makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { hashLicenseKey } from "@marquekey/platform/secrets";
import { SECONDS } from "@marquekey/platform/time";
import { Marquekey } from "@marquekey/sdk";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { applyPendingBulks } from "./licenses.bulk.apply.ts";
import { installCeiling, withLicense } from "./testing/licenses.fixtures.ts";

const harness = useHarness("licenses_bulk_sdk");
const realFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    harness.app.request(input instanceof Request ? input : String(input), init)) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function activated() {
  const setup = await withLicense(harness);
  await harness.db
    .delete(planEntitlements)
    .where(and(eq(planEntitlements.planId, setup.plan.id), eq(planEntitlements.kind, "wildcard")));
  const licenseKey = `mk_lic_test_${randomBytes(24).toString("base64url")}`;
  await makeLicenseKey(setup.ctx, {
    license: setup.license,
    keyHash: hashLicenseKey(licenseKey),
  });
  const license = await Marquekey.load({
    product: setup.scope.productId,
    publicKey: setup.publicKey,
    server: "http://localhost",
    storage: Marquekey.memoryStorage(),
    autoRefresh: false,
    clock: () => harness.clock.now().getTime(),
  });
  await license.activate(licenseKey);
  return { setup, license };
}

async function bulk(setup: Awaited<ReturnType<typeof activated>>["setup"], action: unknown) {
  const previewed = await harness.request(setup.owner, "POST", "/v1/licenses/bulk/preview", {
    selection: { productId: setup.scope.productId, licenseIds: [setup.license.id] },
    action,
  });
  expect(previewed.status).toBe(200);
  const applied = await harness.request(
    setup.owner,
    "POST",
    "/v1/licenses/bulk",
    { previewToken: (previewed.json as { previewToken: string }).previewToken },
    { headers: { "idempotency-key": `sdk-${Math.random()}` } },
  );
  expect(applied.status).toBe(201);
  await applyPendingBulks(harness.deps);
  return (await harness.request(setup.owner, "GET", `/v1/licenses/bulk/${(applied.json as { id: string }).id}`))
    .json as { status: string; changed: number; failed: number; failures: { code: string }[] };
}

test("an activated instance receives a feature added in bulk on its next refresh, without a new key", async () => {
  const { setup, license } = await activated();
  expect([license.has("audit"), license.has("reports"), license.limit("seats")]).toEqual([true, false, 25]);
  const operation = await bulk(setup, { type: "addFeatures", features: ["reports"] });
  expect(operation).toMatchObject({ status: "completed", changed: 1, failed: 0 });
  expect(license.has("reports")).toBe(false);
  harness.clock.advance(SECONDS.minute * 1000);
  await license.refresh();
  expect([license.state, license.has("audit"), license.has("reports")]).toEqual(["valid", true, true]);

  await bulk(setup, { type: "removeFeatures", features: ["audit"] });
  harness.clock.advance(SECONDS.minute * 1000);
  await license.refresh();
  expect([license.has("audit"), license.has("reports")]).toEqual([false, true]);
});

test("a bulk change above the certificate ceiling fails for that license with the ceiling code", async () => {
  const { setup, license } = await activated();
  await installCeiling(harness, setup, { features: ["audit"], limits: { seats: 25 }, mdl: 400 * SECONDS.day });
  const operation = await bulk(setup, { type: "addFeatures", features: ["reports"] });
  expect(operation).toMatchObject({ status: "completed", changed: 0, failed: 1 });
  expect(operation.failures[0]?.code).toBe("exceeds_issuer_certificate");
  harness.clock.advance(SECONDS.minute * 1000);
  await license.refresh();
  expect(license.has("reports")).toBe(false);
});
