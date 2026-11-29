import { expect, test } from "bun:test";
import { storePlans } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { installCeiling } from "../licenses/testing/licenses.fixtures.ts";
import { newPlan, storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";

const harness = useHarness("store_plans");
const vendorId = fixtureId(seededRandom("store_plans"), "ven_");

interface PresetBody {
  id: string;
  planId: string;
  features: string[] | null;
  defaultInterval: string | null;
  isPublished: boolean;
  isShownInStore: boolean;
  hiddenReason: string | null;
}

const preset = (productId: string, planId: string, extra: Record<string, unknown> = {}) => ({
  productId,
  planId,
  nameLabels: { en: "Pro", es: "Pro" },
  ...extra,
});

test("a preset of the plans model shows once it is published and its plan has a price", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId);
  const created = await harness.request(owner, "POST", "/v1/store-plans", preset(productId, planId));
  expect(created.status).toBe(201);
  const draft = created.json as PresetBody;
  expect(draft).toMatchObject({
    defaultInterval: "P1M",
    isPublished: false,
    isShownInStore: false,
    hiddenReason: "draft",
  });
  const published = await harness.request(owner, "PATCH", `/v1/store-plans/${draft.id}`, { isPublished: true });
  expect(published.json).toMatchObject({ hiddenReason: "not_priced" });
  await harness.request(owner, "POST", "/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 4900 });
  const shown = await harness.request(owner, "GET", `/v1/store-plans/${draft.id}`);
  expect(shown.json).toMatchObject({ isShownInStore: true, hiddenReason: null });
  const listed = await harness.request(owner, "GET", `/v1/store-plans?productId=${productId}`);
  expect((listed.json as { data: PresetBody[] }).data.map((item) => item.id)).toEqual([draft.id]);
});

test("a perpetual preset needs a one-time price and a model that is off hides the preset", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId, { pricingModels: ["calculator"] });
  const perpetual = (
    await harness.request(
      owner,
      "POST",
      "/v1/store-plans",
      preset(productId, planId, { defaultInterval: null, isPublished: true }),
    )
  ).json as PresetBody;
  expect(perpetual.hiddenReason).toBe("model_off");
  await harness.db
    .update(storeSettings)
    .set({ pricingModels: ["plans"] })
    .where(and(eq(storeSettings.vendorId, vendorId), eq(storeSettings.productId, productId)));
  await harness.request(owner, "POST", "/v1/prices", { productId, kind: "plan", planId, monthlyAmount: 100 });
  expect((await harness.request(owner, "GET", `/v1/store-plans/${perpetual.id}`)).json).toMatchObject({
    hiddenReason: "not_priced",
  });
});

test("a calculator preset lists sellable features that all have a price", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId, { pricingModels: ["calculator"] });
  const body = preset(productId, planId, { features: ["reports"], isPublished: true });
  const created = (await harness.request(owner, "POST", "/v1/store-plans", body)).json as PresetBody;
  expect(created).toMatchObject({ features: ["reports"], hiddenReason: "not_priced" });
  await harness.request(owner, "POST", "/v1/prices", {
    productId,
    kind: "feature",
    featureKey: "reports",
    monthlyAmount: 10,
  });
  expect((await harness.request(owner, "GET", `/v1/store-plans/${created.id}`)).json).toMatchObject({
    hiddenReason: null,
  });
  const notSold = await harness.request(
    owner,
    "POST",
    "/v1/store-plans",
    preset(productId, planId, { features: ["beta"] }),
  );
  expect(notSold.json).toMatchObject({ code: "not_sold_in_store" });
  const empty = await harness.request(owner, "POST", "/v1/store-plans", preset(productId, planId, { features: [] }));
  expect(empty.status).toBe(400);
  const perpetual = await harness.request(
    owner,
    "POST",
    "/v1/store-plans",
    preset(productId, planId, { features: ["reports"], defaultInterval: null }),
  );
  expect(perpetual.json).toMatchObject({ code: "invalid_request" });
});

test("the system plan custom is never a preset and a plan outside the product is not found", async () => {
  const first = await storeProduct(harness, vendorId);
  const second = await storeProduct(harness, vendorId);
  const custom = await harness.request(
    first.owner,
    "POST",
    "/v1/store-plans",
    preset(first.productId, first.customPlanId),
  );
  expect(custom.status).toBe(422);
  expect(custom.json).toMatchObject({ code: "not_sold_in_store" });
  const foreign = await harness.request(first.owner, "POST", "/v1/store-plans", preset(first.productId, second.planId));
  expect(foreign.status).toBe(404);
  const terms = await harness.request(first.owner, "PUT", `/v1/plans/${first.customPlanId}/store-terms`, {
    allowsOffline: true,
    offlineMinInterval: null,
    includedSupportLevel: null,
    perpetualIncludedInstances: null,
  });
  expect(terms.json).toMatchObject({ code: "not_sold_in_store" });
});

test("periods and instances must be offered", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId, { instancesMax: 5 });
  const post = (extra: Record<string, unknown>) =>
    harness.request(owner, "POST", "/v1/store-plans", preset(productId, planId, extra));
  expect((await post({ defaultInterval: "P6M" })).json).toMatchObject({ code: "interval_unavailable" });
  expect((await post({ defaultInstances: 6 })).json).toMatchObject({ code: "invalid_quantity", max: 5 });
  expect((await post({ defaultInstances: 5, defaultInterval: "P1Y" })).status).toBe(201);
});

test("a plan with a published preset cannot be archived and an unpublished one can", async () => {
  const { owner, productId } = await storeProduct(harness, vendorId);
  const planId = await newPlan(harness, owner, productId);
  const created = (
    await harness.request(owner, "POST", "/v1/store-plans", preset(productId, planId, { isPublished: true }))
  ).json as PresetBody;
  const refused = await harness.request(owner, "POST", `/v1/plans/${planId}/archive`);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "plan_in_store" });
  await harness.request(owner, "PATCH", `/v1/store-plans/${created.id}`, { isPublished: false });
  expect((await harness.request(owner, "POST", `/v1/plans/${planId}/archive`)).status).toBe(200);
  const publish = await harness.request(owner, "PATCH", `/v1/store-plans/${created.id}`, { isPublished: true });
  expect(publish.json).toMatchObject({ code: "plan_archived" });
});

test("a preset is deleted unless orders or licenses use it", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId);
  const created = (await harness.request(owner, "POST", "/v1/store-plans", preset(productId, planId)))
    .json as PresetBody;
  expect((await harness.request(owner, "DELETE", `/v1/store-plans/${created.id}`)).status).toBe(204);
  const gone = await harness.db.select().from(storePlans).where(eq(storePlans.id, created.id));
  expect(gone).toEqual([]);
  expect((await harness.request(owner, "GET", `/v1/store-plans/${created.id}`)).status).toBe(404);
});

test("the store terms of a plan default to nothing and validate offline, support and instances", async () => {
  const { owner, productId, planId } = await storeProduct(harness, vendorId, {
    intervals: [
      { interval: "P1M", discountPercent: 0, enabled: true },
      { interval: "P6M", discountPercent: 10, enabled: true },
    ],
  });
  const path = `/v1/plans/${planId}/store-terms`;
  expect((await harness.request(owner, "GET", path)).json).toEqual({
    planId,
    allowsOffline: false,
    offlineMinInterval: null,
    includedSupportLevel: null,
    perpetualIncludedInstances: null,
  });
  const put = (extra: Record<string, unknown>) =>
    harness.request(owner, "PUT", path, {
      allowsOffline: false,
      offlineMinInterval: null,
      includedSupportLevel: null,
      perpetualIncludedInstances: null,
      ...extra,
    });
  const offline = await put({ allowsOffline: true, offlineMinInterval: "P6M", perpetualIncludedInstances: 2 });
  expect(offline.json).toMatchObject({ allowsOffline: true, offlineMinInterval: "P6M", perpetualIncludedInstances: 2 });
  expect((await harness.request(owner, "GET", path)).json).toMatchObject({ offlineMinInterval: "P6M" });
  expect((await put({ allowsOffline: true, offlineMinInterval: "P1Y" })).json).toMatchObject({
    code: "interval_unavailable",
  });
  expect((await put({ includedSupportLevel: "missing" })).json).toMatchObject({ code: "invalid_request" });
  expect((await put({ perpetualIncludedInstances: 1_000 })).json).toMatchObject({ code: "invalid_quantity" });
  const cleared = await put({ offlineMinInterval: "P6M" });
  expect(cleared.json).toMatchObject({ allowsOffline: false, offlineMinInterval: null });
  expect(productId).toBeString();
});

test("a preset is refused when the issuer certificate caps the instances", async () => {
  const setup = await withRoot(harness);
  await installCeiling(harness, setup, { features: [], limits: {}, mdl: 86_400 * 400 });
  await harness.db
    .insert(storeSettings)
    .values({ vendorId: setup.scope.vendorId, productId: setup.scope.productId, mode: "test" })
    .onConflictDoNothing();
  const plan = await harness.request(setup.owner, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "capped",
    name: "Capped",
  });
  const refused = await harness.request(
    setup.owner,
    "POST",
    "/v1/store-plans",
    preset(setup.scope.productId, (plan.json as { id: string }).id, { defaultInstances: 11 }),
  );
  expect(refused.json).toMatchObject({ code: "exceeds_issuer_certificate" });
});
