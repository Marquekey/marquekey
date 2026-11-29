import { expect, test } from "bun:test";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { useHarness } from "../infra/testing.ts";
import { installCeiling } from "../licenses/testing/licenses.fixtures.ts";
import { ownerOf, storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";

const harness = useHarness("addons");
const vendorId = fixtureId(seededRandom("addons"), "ven_");

interface AddonBody {
  id: string;
  kind: string;
  limitKey: string | null;
  unitMonthly: number | null;
  unitOnce: number | null;
  maxUnits: number;
  requiresFeature: string | null;
  archivedAt: string | null;
}

test("a limit add-on prices a catalog limit per unit and the three kinds follow their rules", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId);
  const limit = await harness.request(owner, "POST", "/v1/addons", {
    productId,
    kind: "limit",
    limitKey: "seats",
    unitMonthly: 500,
    unitOnce: 5000,
    maxUnits: 100,
  });
  expect(limit.status).toBe(201);
  expect(limit.json).toMatchObject({
    kind: "limit",
    limitKey: "seats",
    unitMonthly: 500,
    unitOnce: 5000,
    maxUnits: 100,
  });
  const instances = await harness.request(owner, "POST", "/v1/addons", {
    productId,
    kind: "instances",
    unitOnce: 9900,
    maxUnits: 10,
  });
  expect(instances.status).toBe(201);
  const support = await harness.request(owner, "POST", "/v1/addons", { productId, kind: "support", maxUnits: 1 });
  expect(support.status).toBe(201);
  const listed = await harness.request(owner, "GET", `/v1/addons?productId=${productId}&kind=limit`);
  expect((listed.json as { data: AddonBody[] }).data).toHaveLength(1);
});

test("an add-on that breaks the rules of its kind is refused", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId);
  const post = (body: Record<string, unknown>) =>
    harness.request(owner, "POST", "/v1/addons", { productId, maxUnits: 5, ...body });
  expect((await post({ kind: "limit", maxUnits: 5 })).json).toMatchObject({ code: "invalid_addon" });
  expect((await post({ kind: "limit", limitKey: "seats" })).json).toMatchObject({ code: "invalid_addon" });
  expect((await post({ kind: "limit", limitKey: "missing", unitMonthly: 1 })).json).toMatchObject({
    code: "invalid_terms",
  });
  expect((await post({ kind: "instances", unitMonthly: 1 })).json).toMatchObject({ code: "invalid_addon" });
  expect((await post({ kind: "instances", limitKey: "seats", unitOnce: 1 })).json).toMatchObject({
    code: "invalid_addon",
  });
  expect((await post({ kind: "support", unitOnce: 1 })).json).toMatchObject({ code: "invalid_addon" });
  expect(
    (await post({ kind: "limit", limitKey: "seats", unitMonthly: 1, requiresFeature: "missing" })).json,
  ).toMatchObject({
    code: "invalid_terms",
  });
  expect((await post({ kind: "instances", unitOnce: 1, requiresFeature: "reports" })).json).toMatchObject({
    code: "invalid_addon",
  });
  expect((await post({ kind: "instances", unitOnce: 1, maxUnits: 0 })).status).toBe(400);
});

test("each kind and limit has one live add-on and archiving frees its place", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId);
  const body = { productId, kind: "limit", limitKey: "seats", unitMonthly: 1, maxUnits: 5 };
  const first = (await harness.request(owner, "POST", "/v1/addons", body)).json as AddonBody;
  expect((await harness.request(owner, "POST", "/v1/addons", body)).json).toMatchObject({ code: "invalid_addon" });
  await harness.request(owner, "POST", `/v1/addons/${first.id}/archive`);
  const second = (await harness.request(owner, "POST", "/v1/addons", body)).json as AddonBody;
  const clash = await harness.request(owner, "POST", `/v1/addons/${first.id}/unarchive`);
  expect(clash.json).toMatchObject({ code: "invalid_addon" });
  expect(second.archivedAt).toBeNull();
});

test("an update changes prices and units and keeps the rules", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId);
  const addon = (
    await harness.request(owner, "POST", "/v1/addons", {
      productId,
      kind: "instances",
      unitOnce: 100,
      maxUnits: 5,
    })
  ).json as AddonBody;
  const updated = await harness.request(owner, "PATCH", `/v1/addons/${addon.id}`, { unitOnce: 200, maxUnits: 8 });
  expect(updated.json).toMatchObject({ unitOnce: 200, maxUnits: 8 });
  const monthly = await harness.request(owner, "PATCH", `/v1/addons/${addon.id}`, { unitMonthly: 10 });
  expect(monthly.json).toMatchObject({ code: "invalid_addon" });
});

test("an add-on above the certificate of the issuer is refused", async () => {
  const setup = await withRoot(harness);
  const base = `/v1/products/${setup.scope.productId}`;
  await harness.request(setup.owner, "POST", `${base}/limits`, { code: "seats" });
  await installCeiling(harness, setup, { features: [], limits: { seats: 5 }, mdl: 86_400 * 400 });
  const post = (body: Record<string, unknown>) =>
    harness.request(setup.owner, "POST", "/v1/addons", { productId: setup.scope.productId, ...body });
  expect((await post({ kind: "limit", limitKey: "seats", unitMonthly: 1, maxUnits: 6 })).json).toMatchObject({
    code: "exceeds_issuer_certificate",
  });
  expect((await post({ kind: "limit", limitKey: "seats", unitMonthly: 1, maxUnits: 5 })).status).toBe(201);
  expect((await post({ kind: "instances", unitOnce: 1, maxUnits: 50 })).json).toMatchObject({
    code: "exceeds_issuer_certificate",
  });
});

test("a viewer cannot write add-ons", async () => {
  const { productId } = await storeProduct(harness, vendorId);
  const viewer = ownerOf(vendorId, { role: "viewer" });
  const refused = await harness.request(viewer, "POST", "/v1/addons", {
    productId,
    kind: "support",
    maxUnits: 1,
  });
  expect(refused.status).toBe(403);
});
