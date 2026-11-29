import { expect, test } from "bun:test";
import { productFeatures, productMetadataSchemas } from "@marquekey/db/catalog";
import { events } from "@marquekey/db/events";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import { and, eq } from "drizzle-orm";
import { ZodError } from "zod";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { isCatalogKey } from "./catalog.keys.ts";
import { checkMetadata } from "./catalog.metadata.ts";

const random = seededRandom("catalog");
const harness = useHarness("catalog");
const vendorId = fixtureId(random, "ven_");

const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "test",
  resellerId: null,
  ...extra,
});

let counter = 0;
async function newProduct() {
  const response = await harness.request(owner(), "POST", "/v1/products", {
    slug: `catalog-${counter++}`,
    name: "Catalog product",
  });
  return (response.json as { id: string }).id;
}

function fixtureOf(productId: string, mode: "test" | "live" = "test") {
  return createFixtureContext(harness.sql, { seed: `catalog:${counter++}`, tenant: { vendorId, productId, mode } });
}

test("ids follow the grammar of 5.3: snake case, camel case and one dotted segment pass, the rest fail", () => {
  for (const key of ["sso", "audit_log", "auth.sso", "instance.ha", "sso.users", "seats", "maxUsers", "a-b"]) {
    expect(isCatalogKey(key)).toBe(true);
  }
  for (const key of ["", "Sso", "1sso", "a..b", "a.b.c", "a b", "sso-", "_a", "a".repeat(65), "a.B_c.d"]) {
    expect(isCatalogKey(key)).toBe(false);
  }
});

test("features and limits are created, edited and listed; an invalid id answers invalid_feature_key", async () => {
  const productId = await newProduct();
  const base = `/v1/products/${productId}`;
  const created = await harness.request(owner(), "POST", `${base}/features`, {
    code: "auth.sso",
    labels: { en: "Single sign-on", es: "SSO" },
  });
  expect(created.status).toBe(201);
  const ssoId = (created.json as { id: string }).id;
  expect(created.json).toMatchObject({ code: "auth.sso", sellable: true, archivedAt: null });
  const bad = await harness.request(owner(), "POST", `${base}/features`, { code: "Not Valid" });
  expect(bad.status).toBe(422);
  expect(bad.json).toMatchObject({ code: "invalid_feature_key" });
  const duplicate = await harness.request(owner(), "POST", `${base}/features`, { code: "auth.sso" });
  expect(duplicate.json).toMatchObject({ code: "catalog_exists" });
  const patched = await harness.request(owner(), "PATCH", `/v1/features/${ssoId}`, { sellable: false });
  expect(patched.json).toMatchObject({ sellable: false });
  const dotted = await harness.request(owner(), "POST", `${base}/limits`, { code: "sso.users" });
  expect(dotted.json).toMatchObject({ code: "invalid_feature_key" });
  const unknownFeature = await harness.request(owner(), "POST", `${base}/limits`, {
    code: "sso.users",
    featureCode: "missing",
  });
  expect(unknownFeature.json).toMatchObject({ code: "invalid_feature_key" });
  await harness.request(owner(), "POST", `${base}/features`, { code: "sso" });
  const limit = await harness.request(owner(), "POST", `${base}/limits`, {
    code: "sso.users",
    featureCode: "sso",
    unit: "users",
  });
  expect(limit.status).toBe(201);
  expect(limit.json).toMatchObject({ code: "sso.users", featureCode: "sso", unit: "users" });
  const listed = await harness.request(owner(), "GET", `${base}/features?limit=1`);
  const page = listed.json as { data: { code: string }[]; nextCursor: string | null };
  expect(page.data.map((item) => item.code)).toEqual(["auth.sso"]);
  const second = await harness.request(owner(), "GET", `${base}/features?limit=1&cursor=${page.nextCursor}`);
  expect((second.json as { data: { code: string }[] }).data.map((item) => item.code)).toEqual(["sso"]);
  const missing = await harness.request(owner(), "PATCH", `/v1/features/${fixtureId(random, "feat_")}`, {
    sellable: true,
  });
  expect(missing.status).toBe(404);
});

test("the catalog is live: a developer, a test key and a CLI session of test get catalog_requires_live", async () => {
  const productId = await newProduct();
  const path = `/v1/products/${productId}/features`;
  const attempts: [string, TestPrincipal][] = [
    ["developer", owner({ role: "developer" })],
    ["test key", owner({ credential: "api_key", scopes: ["products:write"] })],
    ["test CLI", owner({ credential: "cli", modeMax: "test" })],
  ];
  for (const [label, principal] of attempts) {
    const response = await harness.request(principal, "POST", path, { code: `by_${label.replace(" ", "_")}` });
    expect(`${label} ${response.status}`).toBe(`${label} 403`);
    expect(response.json).toMatchObject({ code: "catalog_requires_live" });
  }
  const rows = await harness.db.select().from(productFeatures).where(eq(productFeatures.productId, productId));
  expect(rows).toEqual([]);
  const admin = await harness.request(owner({ role: "admin" }), "POST", path, { code: "by_admin" });
  expect(admin.status).toBe(201);
  const liveKey = owner({ credential: "api_key", mode: "live", scopes: ["products:write"] });
  const byLiveKey = await harness.request(liveKey, "POST", path, { code: "by_live_key" });
  expect(byLiveKey.status).toBe(201);
  const readOnlyKey = owner({ credential: "api_key", mode: "live", scopes: ["products:read"] });
  const forbidden = await harness.request(readOnlyKey, "POST", path, { code: "by_read_key" });
  expect(forbidden.json).toMatchObject({ code: "forbidden" });
  const sales = await harness.request(owner({ role: "sales" }), "POST", path, { code: "by_sales" });
  expect(sales.json).toMatchObject({ code: "catalog_requires_live" });
  const developerRead = await harness.request(owner({ role: "developer" }), "GET", path);
  expect(developerRead.status).toBe(200);
});

test("archiving what a plan or a license uses answers catalog_in_use with the list and its id is never reused", async () => {
  const productId = await newProduct();
  const base = `/v1/products/${productId}`;
  const reportsId = (
    (await harness.request(owner(), "POST", `${base}/features`, { code: "reports" })).json as { id: string }
  ).id;
  const seatsId = ((await harness.request(owner(), "POST", `${base}/limits`, { code: "seats" })).json as { id: string })
    .id;
  const ctx = fixtureOf(productId);
  const plan = await makePlan(ctx);
  await makePlanEntitlement(ctx, { plan, kind: "feature", key: "reports" });
  await makePlanEntitlement(ctx, { plan, kind: "limit", key: "seats", value: 5 });
  const blocked = await harness.request(owner(), "POST", `/v1/features/${reportsId}/archive`);
  expect(blocked.status).toBe(409);
  expect(blocked.json).toMatchObject({ code: "catalog_in_use", plans: [{ id: plan.id, slug: plan.slug }] });
  const blockedLimit = await harness.request(owner(), "POST", `/v1/limits/${seatsId}/archive`);
  expect(blockedLimit.json).toMatchObject({ code: "catalog_in_use" });
  await harness.sql`delete from plan_entitlements where plan_id = ${plan.id}`;
  const archived = await harness.request(owner(), "POST", `/v1/features/${reportsId}/archive`);
  expect(archived.status).toBe(200);
  expect((archived.json as { archivedAt: string | null }).archivedAt).not.toBeNull();
  const reuse = await harness.request(owner(), "POST", `${base}/features`, { code: "reports" });
  expect(reuse.json).toMatchObject({ code: "catalog_exists" });
  const hidden = await harness.request(owner(), "GET", `${base}/features`);
  expect((hidden.json as { data: unknown[] }).data).toEqual([]);
  const back = await harness.request(owner(), "POST", `/v1/features/${reportsId}/unarchive`);
  expect((back.json as { archivedAt: string | null }).archivedAt).toBeNull();
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  await harness.sql`insert into license_overrides (vendor_id, product_id, mode, license_id, features_add, limits)
    values (${vendorId}, ${productId}, 'test', ${license.id}, '{reports}', '{"seats": 3}')`;
  const byLicense = await harness.request(owner(), "POST", `/v1/features/${reportsId}/archive`);
  expect(byLicense.json).toMatchObject({ code: "catalog_in_use", licenses: [{ id: license.id }] });
  const byLicenseLimit = await harness.request(owner(), "POST", `/v1/limits/${seatsId}/archive`);
  expect(byLicenseLimit.json).toMatchObject({ code: "catalog_in_use", licenses: [{ id: license.id }] });
});

test("metadata schemas are versioned, immutable and limited to the allowed subset", async () => {
  const productId = await newProduct();
  const path = `/v1/products/${productId}/metadata-schemas`;
  const schema = {
    type: "object",
    required: ["tier"],
    properties: {
      tier: { type: "string", enum: ["free", "pro"] },
      seats: { type: "integer", minimum: 1, maximum: 500 },
      beta: { type: "boolean" },
    },
  };
  const first = await harness.request(owner(), "POST", path, { schema });
  expect(first.status).toBe(201);
  expect(first.json).toMatchObject({
    version: 1,
    suggestions: [
      { field: "beta", as: "feature" },
      { field: "seats", as: "limit" },
    ],
  });
  const same = await harness.request(owner(), "POST", path, { schema });
  expect((same.json as { version: number }).version).toBe(1);
  const next = await harness.request(owner(), "POST", path, { schema: { ...schema, required: [] } });
  expect((next.json as { version: number }).version).toBe(2);
  for (const bad of [
    { type: "object", properties: { a: { $ref: "https://evil.example/schema" } } },
    { type: "string", pattern: "(a+)+$" },
    { type: "nope" },
    "text",
  ]) {
    const rejected = await harness.request(owner(), "POST", path, { schema: bad });
    expect(`${JSON.stringify(bad)} ${rejected.status}`).toBe(`${JSON.stringify(bad)} 400`);
  }
  const listed = await harness.request(owner(), "GET", path);
  expect((listed.json as { data: { version: number }[] }).data.map((item) => item.version)).toEqual([2, 1]);
  const byTestKey = await harness.request(owner({ credential: "api_key", scopes: ["products:write"] }), "POST", path, {
    schema,
  });
  expect(byTestKey.json).toMatchObject({ code: "catalog_requires_live" });
});

test("export and import: the file round-trips, import is idempotent and prune is explicit", async () => {
  const productId = await newProduct();
  const base = `/v1/products/${productId}/catalog`;
  const file = {
    v: 1,
    features: [
      { code: "sso", labels: { en: "SSO" }, sellable: true },
      { code: "audit", sellable: false },
    ],
    limits: [{ code: "sso.users", featureCode: "sso", unit: "users" }, { code: "seats" }],
    metadataSchema: { type: "object", properties: { tier: { type: "string" } } },
  };
  const first = await harness.request(owner(), "PUT", base, file);
  expect(first.status).toBe(200);
  expect(first.json).toMatchObject({
    features: { created: 2, unchanged: 0 },
    limits: { created: 2 },
    metadataSchema: "created",
  });
  const catalogEvents = async () =>
    (await harness.db.select().from(events).where(eq(events.action, "catalog.updated"))).filter(
      (event) => event.data.productId === productId,
    );
  const eventsAfterFirst = await catalogEvents();
  expect(eventsAfterFirst.length).toBeGreaterThan(0);
  const second = await harness.request(owner(), "PUT", base, file);
  expect(second.json).toMatchObject({
    features: { created: 0, updated: 0, unchanged: 2 },
    limits: { created: 0, updated: 0, unchanged: 2 },
    metadataSchema: "unchanged",
  });
  const eventsAfterSecond = await catalogEvents();
  expect(eventsAfterSecond).toHaveLength(eventsAfterFirst.length);
  const exported = await harness.request(owner(), "GET", base);
  expect(exported.json).toMatchObject({
    v: 1,
    features: [
      { code: "audit", sellable: false, archived: false },
      { code: "sso", labels: { en: "SSO" }, archived: false },
    ],
    limits: [
      { code: "seats", featureCode: null },
      { code: "sso.users", featureCode: "sso", unit: "users" },
    ],
    metadataSchema: file.metadataSchema,
  });
  const smaller = { ...file, features: [file.features[0]], limits: [file.limits[0]] };
  const withoutPrune = await harness.request(owner(), "PUT", base, smaller);
  expect(withoutPrune.json).toMatchObject({ features: { archived: 0, unchanged: 1 }, limits: { archived: 0 } });
  const pruned = await harness.request(owner(), "PUT", `${base}?prune=true`, smaller);
  expect(pruned.json).toMatchObject({ features: { archived: 1 }, limits: { archived: 1 } });
  const [audit] = await harness.db
    .select()
    .from(productFeatures)
    .where(and(eq(productFeatures.productId, productId), eq(productFeatures.key, "audit")));
  expect(audit?.archivedAt).not.toBeNull();
  const restored = await harness.request(owner(), "PUT", base, file);
  expect(restored.json).toMatchObject({ features: { unarchived: 1, archived: 0 }, limits: { unarchived: 1 } });
});

test("import is all or nothing: one invalid id or one item in use leaves the catalog untouched", async () => {
  const productId = await newProduct();
  const base = `/v1/products/${productId}/catalog`;
  const invalid = await harness.request(owner(), "PUT", base, {
    v: 1,
    features: [{ code: "good" }, { code: "Bad Id" }],
    limits: [],
  });
  expect(invalid.json).toMatchObject({ code: "invalid_feature_key" });
  const unsupported = await harness.request(owner(), "PUT", base, { v: 2, features: [], limits: [] });
  expect(unsupported.status).toBe(400);
  await harness.request(owner(), "PUT", base, { v: 1, features: [{ code: "used" }, { code: "free" }], limits: [] });
  const ctx = fixtureOf(productId);
  const plan = await makePlan(ctx);
  await makePlanEntitlement(ctx, { plan, kind: "feature", key: "used" });
  const blocked = await harness.request(owner(), "PUT", `${base}?prune=true`, {
    v: 1,
    features: [{ code: "new" }],
    limits: [],
  });
  expect(blocked.json).toMatchObject({ code: "catalog_in_use" });
  const rows = await harness.db.select().from(productFeatures).where(eq(productFeatures.productId, productId));
  expect(rows.map((row) => row.key).sort()).toEqual(["free", "used"]);
  expect(rows.every((row) => row.archivedAt === null)).toBe(true);
});

test("the catalog of another vendor answers 404 like one that does not exist", async () => {
  const productId = await newProduct();
  const stranger = { vendorId: fixtureId(random, "ven_"), mode: "test" as const, resellerId: null };
  const foreign = await harness.request(stranger, "POST", `/v1/products/${productId}/features`, { code: "stolen" });
  const ghost = await harness.request(stranger, "POST", `/v1/products/${fixtureId(random, "prod_")}/features`, {
    code: "stolen",
  });
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
});

test("a feature with active limits cannot be archived and import cannot point a limit to an archived feature or move it", async () => {
  const productId = await newProduct();
  const base = `/v1/products/${productId}`;
  const feature = (await harness.request(owner(), "POST", `${base}/features`, { code: "sso" })).json as { id: string };
  const limit = (await harness.request(owner(), "POST", `${base}/limits`, { code: "sso.users", featureCode: "sso" }))
    .json as { id: string };
  const blocked = await harness.request(owner(), "POST", `/v1/features/${feature.id}/archive`);
  expect(blocked.json).toMatchObject({ code: "catalog_in_use", limits: [{ id: limit.id, code: "sso.users" }] });
  await harness.request(owner(), "POST", `/v1/limits/${limit.id}/archive`);
  expect((await harness.request(owner(), "POST", `/v1/features/${feature.id}/archive`)).status).toBe(200);
  const file = {
    v: 1,
    features: [{ code: "sso", archived: true }, { code: "audit" }],
    limits: [{ code: "audit.events", featureCode: "sso" }],
  };
  const toArchived = await harness.request(owner(), "PUT", `${base}/catalog`, file);
  expect(toArchived.json).toMatchObject({ code: "invalid_feature_key" });
  await harness.request(owner(), "PUT", `${base}/catalog`, {
    v: 1,
    features: [{ code: "audit" }],
    limits: [{ code: "audit.events", featureCode: "audit" }],
  });
  const moved = await harness.request(owner(), "PUT", `${base}/catalog`, {
    v: 1,
    features: [{ code: "audit" }, { code: "other" }],
    limits: [{ code: "audit.events", featureCode: "other" }],
  });
  expect(moved.status).toBe(400);
});

test("a stored metadata schema that is not a valid schema is refused when it is read", async () => {
  const productId = await newProduct();
  await harness.db
    .insert(productMetadataSchemas)
    .values({ vendorId, productId, version: 1, schema: { type: "tuple", properties: [] } });
  const checked = checkMetadata(harness.db, { vendorId, productId }, { tier: "pro" }, { partial: false });
  await expect(checked).rejects.toBeInstanceOf(ZodError);
});
