import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { planEntitlements, plans } from "@marquekey/db/plans";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { installCeiling } from "../licenses/testing/licenses.fixtures.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";

const random = seededRandom("plans");
const harness = useHarness("plans");
const vendorId = fixtureId(random, "ven_");

const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "test",
  resellerId: null,
  ...extra,
});

interface PlanBody {
  id: string;
  slug: string;
  features: string[];
  wildcard: boolean;
  limits: Record<string, number>;
  archivedAt: string | null;
  msv: number | null;
}

let counter = 0;
async function newProduct(principal: TestPrincipal = owner()) {
  const created = await harness.request(principal, "POST", "/v1/products", {
    slug: `plans-${counter++}`,
    name: "Plans product",
  });
  const productId = (created.json as { id: string }).id;
  const base = `/v1/products/${productId}`;
  for (const code of ["reports", "audit"]) {
    expect((await harness.request(owner(), "POST", `${base}/features`, { code })).status).toBe(201);
  }
  expect((await harness.request(owner(), "POST", `${base}/features`, { code: "beta", sellable: false })).status).toBe(
    201,
  );
  expect((await harness.request(owner(), "POST", `${base}/limits`, { code: "seats" })).status).toBe(201);
  expect(
    (await harness.request(owner(), "POST", `${base}/limits`, { code: "audit.retention", featureCode: "audit" }))
      .status,
  ).toBe(201);
  return productId;
}

const planBody = (productId: string, extra: Record<string, unknown> = {}) => ({
  productId,
  slug: `plan-${counter++}`,
  name: "Pro",
  ...extra,
});

test("a plan takes its defaults from the vendor settings and lists its terms", async () => {
  const productId = await newProduct();
  const created = await harness.request(
    owner(),
    "POST",
    "/v1/plans",
    planBody(productId, { features: ["reports"], limits: { seats: 10 }, maxActivations: 3 }),
  );
  expect(created.status).toBe(201);
  const plan = created.json as PlanBody & Record<string, unknown>;
  expect(plan).toMatchObject({
    features: ["reports"],
    wildcard: false,
    limits: { seats: 10 },
    maxActivations: 3,
    documentSeconds: 30 * 86_400,
    graceSeconds: 14 * 86_400,
    holdsPlaceUntilExpiry: true,
    sellable: true,
    kind: "license",
    licensingModel: "node_locked",
    termDefault: "fixed",
    archivedAt: null,
  });
  const got = await harness.request(owner(), "GET", `/v1/plans/${plan.id}`);
  expect(got.json).toMatchObject({ id: plan.id, features: ["reports"] });
  const listed = await harness.request(owner(), "GET", `/v1/plans?productId=${productId}`);
  expect((listed.json as { data: PlanBody[] }).data.map((item) => item.slug)).toEqual(["custom", plan.slug]);
  const row = await harness.db.select().from(events).where(eq(events.action, "plan.created"));
  expect(row.some((event) => event.data.planId === plan.id && event.mode === "test")).toBe(true);
});

test("features and limits must exist in the catalog and a limit needs its feature enabled", async () => {
  const productId = await newProduct();
  const unknown = await harness.request(
    owner(),
    "POST",
    "/v1/plans",
    planBody(productId, { features: ["missing"], limits: { nothing: 1 } }),
  );
  expect(unknown.status).toBe(422);
  expect(unknown.json).toMatchObject({
    code: "invalid_terms",
    unknownFeatures: ["missing"],
    unknownLimits: ["nothing"],
  });
  const disabled = await harness.request(
    owner(),
    "POST",
    "/v1/plans",
    planBody(productId, { features: ["reports"], limits: { "audit.retention": 30 } }),
  );
  expect(disabled.json).toMatchObject({ code: "invalid_terms", disabledLimits: ["audit.retention"] });
  const withFeature = await harness.request(
    owner(),
    "POST",
    "/v1/plans",
    planBody(productId, { features: ["audit"], limits: { "audit.retention": 30 } }),
  );
  expect(withFeature.status).toBe(201);
  const byWildcard = await harness.request(
    owner(),
    "POST",
    "/v1/plans",
    planBody(productId, { wildcard: true, limits: { "audit.retention": 30 } }),
  );
  expect(byWildcard.status).toBe(201);
  const notSellable = await harness.request(
    owner(),
    "POST",
    "/v1/plans",
    planBody(productId, { wildcard: true, features: ["beta"] }),
  );
  expect(notSellable.status).toBe(201);
  expect(notSellable.json).toMatchObject({ wildcard: true, features: ["beta"] });
});

test("a repeated slug answers plan_exists and an archived product accepts no plans", async () => {
  const productId = await newProduct();
  const body = planBody(productId);
  expect((await harness.request(owner(), "POST", "/v1/plans", body)).status).toBe(201);
  const again = await harness.request(owner(), "POST", "/v1/plans", body);
  expect(again.status).toBe(409);
  expect(again.json).toMatchObject({ code: "plan_exists" });
  const other = await harness.request(owner(), "POST", "/v1/plans", { ...body, productId: await newProduct() });
  expect(other.status).toBe(201);
  await harness.request(owner(), "POST", `/v1/products/${productId}/archive`);
  const archived = await harness.request(owner(), "POST", "/v1/plans", planBody(productId));
  expect(archived.json).toMatchObject({ code: "product_archived" });
});

test("editing replaces the terms, records what changed and leaves an untouched plan alone", async () => {
  const productId = await newProduct();
  const created = await harness.request(
    owner(),
    "POST",
    "/v1/plans",
    planBody(productId, { features: ["reports"], limits: { seats: 10 } }),
  );
  const plan = created.json as PlanBody;
  const same = await harness.request(owner(), "PATCH", `/v1/plans/${plan.id}`, { features: ["reports"] });
  expect(same.status).toBe(200);
  expect(await harness.db.select().from(events).where(eq(events.action, "plan.updated"))).toEqual([]);
  const patched = await harness.request(owner(), "PATCH", `/v1/plans/${plan.id}`, {
    name: "Pro plus",
    features: ["audit"],
    limits: { "audit.retention": 90 },
    holdsPlaceUntilExpiry: false,
    sellable: false,
  });
  expect(patched.json).toMatchObject({
    name: "Pro plus",
    features: ["audit"],
    limits: { "audit.retention": 90 },
    holdsPlaceUntilExpiry: false,
    sellable: false,
  });
  const rows = await harness.db.select().from(planEntitlements).where(eq(planEntitlements.planId, plan.id));
  expect(rows.map((row) => row.key).sort()).toEqual(["audit", "audit.retention"]);
  const changes = await harness.db.select().from(events).where(eq(events.action, "plan.updated"));
  expect(changes).toHaveLength(1);
  expect(changes[0]?.data.changed).toEqual(expect.arrayContaining(["name", "sellable", "terms"]));
  const missing = await harness.request(owner(), "PATCH", `/v1/plans/${fixtureId(random, "plan_")}`, { name: "x" });
  expect(missing.status).toBe(404);
});

test("archiving hides the plan, keeps it readable and unarchiving brings it back", async () => {
  const productId = await newProduct();
  const plan = (await harness.request(owner(), "POST", "/v1/plans", planBody(productId))).json as PlanBody;
  const archived = await harness.request(owner(), "POST", `/v1/plans/${plan.id}/archive`);
  expect(archived.status).toBe(200);
  expect((archived.json as PlanBody).archivedAt).not.toBeNull();
  const hidden = await harness.request(owner(), "GET", `/v1/plans?productId=${productId}`);
  expect((hidden.json as { data: PlanBody[] }).data.map((item) => item.slug)).toEqual(["custom"]);
  const only = await harness.request(owner(), "GET", `/v1/plans?productId=${productId}&archived=only`);
  expect((only.json as { data: PlanBody[] }).data.map((item) => item.id)).toEqual([plan.id]);
  expect((await harness.request(owner(), "GET", `/v1/plans/${plan.id}`)).status).toBe(200);
  const back = await harness.request(owner(), "POST", `/v1/plans/${plan.id}/unarchive`);
  expect((back.json as PlanBody).archivedAt).toBeNull();
  const events_ = await harness.db.select().from(events).where(eq(events.action, "plan.archived"));
  expect(events_).toHaveLength(1);
});

test("the list is a cursor page, ordered by slug", async () => {
  const productId = await newProduct();
  for (const slug of ["bravo", "alpha", "charlie"]) {
    await harness.request(owner(), "POST", "/v1/plans", planBody(productId, { slug }));
  }
  const first = await harness.request(owner(), "GET", `/v1/plans?productId=${productId}&limit=2`);
  const page = first.json as { data: PlanBody[]; nextCursor: string | null };
  expect(page.data.map((item) => item.slug)).toEqual(["alpha", "bravo"]);
  const second = await harness.request(
    owner(),
    "GET",
    `/v1/plans?productId=${productId}&limit=2&cursor=${page.nextCursor}`,
  );
  expect((second.json as { data: PlanBody[]; nextCursor: string | null }).data.map((item) => item.slug)).toEqual([
    "charlie",
    "custom",
  ]);
});

test("plan metadata follows the metadata schema of the product and takes its version", async () => {
  const productId = await newProduct();
  await harness.request(owner(), "POST", `/v1/products/${productId}/metadata-schemas`, {
    schema: { type: "object", properties: { tier: { type: "string", enum: ["free", "pro"] } }, required: ["tier"] },
  });
  const bad = await harness.request(owner(), "POST", "/v1/plans", planBody(productId, { metadata: { tier: "gold" } }));
  expect(bad.status).toBe(422);
  expect(bad.json).toMatchObject({ code: "invalid_metadata" });
  const deep = await harness.request(
    owner(),
    "POST",
    "/v1/plans",
    planBody(productId, { metadata: { tier: "pro", a: { b: { c: 1 } } } }),
  );
  expect(deep.json).toMatchObject({ code: "invalid_metadata" });
  const good = await harness.request(owner(), "POST", "/v1/plans", planBody(productId, { metadata: { tier: "pro" } }));
  expect(good.status).toBe(201);
  expect(good.json).toMatchObject({ metadata: { tier: "pro" }, msv: 1 });
});

test("a closed metadata schema refuses keys of Object.prototype like any other unknown key", async () => {
  const productId = await newProduct();
  await harness.request(owner(), "POST", `/v1/products/${productId}/metadata-schemas`, {
    schema: { type: "object", properties: { tier: { type: "string" } }, additionalProperties: false },
  });
  for (const key of ["constructor", "toString", "hasOwnProperty"]) {
    const metadata = JSON.parse(`{"${key}": 123}`) as Record<string, number>;
    const refused = await harness.request(owner(), "POST", "/v1/plans", planBody(productId, { metadata }));
    expect(`${key} ${refused.status}`).toBe(`${key} 422`);
    expect(refused.json).toMatchObject({ code: "invalid_metadata", reason: `meta.${key}: not allowed` });
  }
});

test("terms outside the certificate of the issuer are refused with the violations", async () => {
  const setup = await withRoot(harness);
  const base = `/v1/products/${setup.scope.productId}`;
  for (const code of ["reports", "audit"]) {
    await harness.request(setup.owner, "POST", `${base}/features`, { code });
  }
  await harness.request(setup.owner, "POST", `${base}/limits`, { code: "seats" });
  await installCeiling(harness, setup, { features: ["reports"], limits: { seats: 5 }, mdl: 86_400 * 400 });
  const body = (extra: Record<string, unknown>) => ({
    productId: setup.scope.productId,
    slug: `ceiling-${counter++}`,
    name: "Ceiling",
    ...extra,
  });
  const refused = await harness.request(
    setup.owner,
    "POST",
    "/v1/plans",
    body({ features: ["audit"], limits: { seats: 9 }, maxActivations: 50 }),
  );
  expect(refused.status).toBe(422);
  expect(refused.json).toMatchObject({ code: "exceeds_issuer_certificate" });
  const violations = (refused.json as { violations: { kind: string; key: string | null }[] }).violations;
  expect(violations.map((item) => `${item.kind}:${item.key}`).sort()).toEqual([
    "activations:null",
    "feature:audit",
    "limit:seats",
  ]);
  const fits = await harness.request(
    setup.owner,
    "POST",
    "/v1/plans",
    body({ features: ["reports"], limits: { seats: 5 }, maxActivations: 10 }),
  );
  expect(fits.status).toBe(201);
});

test("a plan is copied to live with its terms, once, by someone who can write live", async () => {
  const productId = await newProduct();
  const plan = (
    await harness.request(
      owner(),
      "POST",
      "/v1/plans",
      planBody(productId, { slug: "team", features: ["reports"], limits: { seats: 4 }, maxActivations: 2 }),
    )
  ).json as PlanBody;
  const path = `/v1/plans/${plan.id}/copy-to-live`;
  const attempts: [string, TestPrincipal][] = [
    ["developer", owner({ role: "developer" })],
    ["test key", owner({ credential: "api_key", scopes: ["plans:write"] })],
    ["test CLI", owner({ credential: "cli", modeMax: "test" })],
  ];
  for (const [label, principal] of attempts) {
    const response = await harness.request(principal, "POST", path);
    expect(`${label} ${response.status}`).toBe(`${label} 403`);
  }
  const copied = await harness.request(owner(), "POST", path);
  expect(copied.status).toBe(201);
  expect(copied.json).toMatchObject({
    slug: "team",
    features: ["reports"],
    limits: { seats: 4 },
    maxActivations: 2,
    productId,
  });
  const liveId = (copied.json as PlanBody).id;
  expect(liveId).not.toBe(plan.id);
  const live = await harness.db
    .select()
    .from(plans)
    .where(and(eq(plans.id, liveId), eq(plans.mode, "live")));
  expect(live).toHaveLength(1);
  const listedLive = await harness.request(owner({ mode: "live" }), "GET", `/v1/plans?productId=${productId}`);
  expect((listedLive.json as { data: PlanBody[] }).data.map((item) => item.slug)).toEqual(["custom", "team"]);
  const again = await harness.request(owner(), "POST", path);
  expect(again.status).toBe(409);
  expect(again.json).toMatchObject({ code: "plan_exists" });
  const fromLive = await harness.request(owner({ mode: "live" }), "POST", `/v1/plans/${liveId}/copy-to-live`);
  expect(fromLive.json).toMatchObject({ code: "mode_mismatch" });
  const event = await harness.db.select().from(events).where(eq(events.action, "plan.copied_to_live"));
  expect(event[0]).toMatchObject({ mode: "live", productId });
});

test("a key limited to some products neither sees nor edits the plans of the others", async () => {
  const mine = await newProduct();
  const other = await newProduct();
  const theirPlan = (await harness.request(owner(), "POST", "/v1/plans", planBody(other))).json as PlanBody;
  const created = await harness.request(owner(), "POST", "/v1/api-keys", {
    name: "limited",
    scopes: ["plans:read", "plans:write"],
    productIds: [mine],
  });
  const headers = { authorization: `Bearer ${(created.json as { secret: string }).secret}` };
  const call = (method: string, path: string, body?: unknown) => harness.request(null, method, path, body, { headers });
  expect((await call("POST", "/v1/plans", planBody(other))).status).toBe(404);
  expect((await call("GET", `/v1/plans/${theirPlan.id}`)).status).toBe(404);
  expect((await call("PATCH", `/v1/plans/${theirPlan.id}`, { name: "x" })).status).toBe(404);
  expect((await call("POST", "/v1/plans", planBody(mine))).status).toBe(201);
  const listed = await call("GET", "/v1/plans");
  expect((listed.json as { data: PlanBody[] }).data).toHaveLength(2);
});

test("every product is born with a system custom plan per mode, and its terms, archive and unarchive are protected", async () => {
  const productId = await newProduct();
  const customOf = async (principal: TestPrincipal) => {
    const listed = await harness.request(principal, "GET", `/v1/plans?productId=${productId}`);
    return (listed.json as { data: (PlanBody & Record<string, unknown>)[] }).data.filter((plan) => plan.isSystem);
  };
  const [custom] = await customOf(owner());
  expect(custom).toMatchObject({
    slug: "custom",
    isSystem: true,
    sellable: false,
    features: [],
    wildcard: false,
    limits: {},
    archivedAt: null,
  });
  const [live] = await customOf(owner({ mode: "live" }));
  expect(live).toMatchObject({ slug: "custom", isSystem: true, sellable: false });
  expect(live?.id).not.toBe(custom?.id);
  const edit = await harness.request(owner(), "PATCH", `/v1/plans/${custom?.id}`, { features: ["reports"] });
  expect(edit.status).toBe(409);
  expect(edit.json).toMatchObject({ code: "system_plan" });
  expect(
    (await harness.request(owner(), "PATCH", `/v1/plans/${custom?.id}`, { limits: { seats: 1 } })).json,
  ).toMatchObject({ code: "system_plan" });
  const archive = await harness.request(owner(), "POST", `/v1/plans/${custom?.id}/archive`);
  expect(archive.status).toBe(409);
  expect(archive.json).toMatchObject({ code: "system_plan" });
  const defaults = await harness.request(owner(), "PATCH", `/v1/plans/${custom?.id}`, {
    maxActivations: 4,
    graceSeconds: 86_400,
  });
  expect(defaults.status).toBe(200);
  expect(defaults.json).toMatchObject({ maxActivations: 4, graceSeconds: 86_400 });
});
