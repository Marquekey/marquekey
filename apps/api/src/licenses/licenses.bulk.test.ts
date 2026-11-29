import { afterEach, expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { licenseBulkOperations, licenses } from "@marquekey/db/licenses";
import { productModes } from "@marquekey/db/products";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicenseBulkOperation } from "@marquekey/db/testing/licenses.factory";
import { and, eq } from "drizzle-orm";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { applyPendingBulks } from "./licenses.bulk.apply.ts";
import { pruneBulkOperations } from "./licenses.bulk.retention.ts";

const random = seededRandom("licenses_bulk");
const harness = useHarness("licenses_bulk");
const DAY = 86_400_000;

interface Preview {
  previewToken: string;
  total: number;
  missing: number;
  willChange: number;
  unchanged: number;
  failures: { licenseId: string; code: string }[];
}

interface Operation {
  id: string;
  status: string;
  total: number;
  processed: number;
  changed: number;
  unchanged: number;
  failed: number;
  failures: { licenseId: string; code: string }[];
}

afterEach(async () => {
  await harness.db.delete(instanceSettings);
  await harness.db.delete(licenseBulkOperations);
});

let counter = 0;

async function setup(options: { live?: boolean; count?: number } = {}) {
  const vendorId = fixtureId(random, "ven_");
  const mode = options.live ? "live" : "test";
  const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({ vendorId, mode, resellerId: null, ...extra });
  const testOwner = owner({ mode: "test" });
  const product = (
    await harness.request(testOwner, "POST", "/v1/products", { slug: `bulk-${counter++}`, name: "Bulk product" })
  ).json as { id: string };
  const base = `/v1/products/${product.id}`;
  for (const code of ["reports", "audit", "export"]) {
    await harness.request(testOwner, "POST", `${base}/features`, { code });
  }
  for (const code of ["seats", "projects"]) {
    await harness.request(testOwner, "POST", `${base}/limits`, { code });
  }
  if (options.live) {
    await harness.db
      .update(productModes)
      .set({ wentLiveAt: harness.clock.now() })
      .where(and(eq(productModes.productId, product.id), eq(productModes.mode, "live")));
  }
  const makePlan = async (slug: string, features: string[]) =>
    (
      await harness.request(owner(), "POST", "/v1/plans", {
        productId: product.id,
        slug,
        name: slug,
        features,
        limits: { seats: 10 },
        maxActivations: 5,
      })
    ).json as { id: string };
  const pro = await makePlan("pro", ["reports"]);
  const team = await makePlan("team", ["reports", "audit"]);
  const customers: string[] = [];
  for (let index = 0; index < (options.count ?? 3); index++) {
    const customer = (
      await harness.request(owner(), "POST", "/v1/customers", { name: `Customer ${index}`, contacts: [] })
    ).json as { id: string };
    customers.push(customer.id);
  }
  const endsAt = new Date(harness.clock.now().getTime() + 90 * DAY).toISOString();
  const licenseIds: string[] = [];
  for (const customerId of customers) {
    const created = await harness.request(owner(), "POST", "/v1/licenses", {
      planId: pro.id,
      customerId,
      contractEndsAt: endsAt,
    });
    expect(created.status).toBe(201);
    licenseIds.push((created.json as { license: { id: string } }).license.id);
  }
  const preview = async (action: unknown, selection: Record<string, unknown> = {}, principal = owner()) =>
    harness.request(principal, "POST", "/v1/licenses/bulk/preview", {
      selection: { productId: product.id, ...selection },
      action,
    });
  const apply = async (previewToken: string, principal = owner()) =>
    harness.request(principal, "POST", "/v1/licenses/bulk", { previewToken }, { headers: idem() });
  const run = async (action: unknown, selection: Record<string, unknown> = {}) => {
    const previewed = await preview(action, selection);
    expect(previewed.status).toBe(200);
    const applied = await apply((previewed.json as Preview).previewToken);
    expect(applied.status).toBe(201);
    await applyPendingBulks(harness.deps);
    return (await harness.request(owner(), "GET", `/v1/licenses/bulk/${(applied.json as Operation).id}`))
      .json as Operation;
  };
  const get = async (id: string) =>
    (await harness.request(owner(), "GET", `/v1/licenses/${id}`)).json as {
      revision: number;
      status: string;
      planId: string;
      overrides: { featuresAdd: string[]; featuresRemove: string[]; limits: Record<string, number> };
      effective: { features: string[]; limits: Record<string, number> };
    };
  return { vendorId, owner, productId: product.id, pro, team, customers, licenseIds, preview, apply, run, get };
}

let keyCounter = 0;
const idem = () => ({ "idempotency-key": `bulk-${keyCounter++}` });

test("a preview counts what would change and writes nothing to the licenses", async () => {
  const s = await setup();
  const result = await s.preview({ type: "addFeatures", features: ["audit"] });
  expect(result.status).toBe(200);
  expect(result.json).toMatchObject({ total: 3, willChange: 3, unchanged: 0, missing: 0, failures: [] });
  for (const id of s.licenseIds) {
    expect((await s.get(id)).revision).toBe(1);
  }
  expect(await harness.db.select().from(events).where(eq(events.action, "license.updated"))).toHaveLength(0);
  const already = await s.preview({ type: "addFeatures", features: ["reports"] });
  expect(already.json).toMatchObject({ total: 3, willChange: 0, unchanged: 3 });
  const rows = await harness.db.select().from(licenseBulkOperations);
  expect(rows.every((row) => row.status === "previewed")).toBe(true);
});

test("applying a preview adds the feature to every selected license with one event each", async () => {
  const s = await setup();
  const operation = await s.run({ type: "addFeatures", features: ["audit"] });
  expect(operation).toMatchObject({ status: "completed", total: 3, processed: 3, changed: 3, unchanged: 0, failed: 0 });
  for (const id of s.licenseIds) {
    const license = await s.get(id);
    expect(license.revision).toBe(2);
    expect(license.overrides.featuresAdd).toEqual(["audit"]);
    expect(license.effective.features).toEqual(["audit", "reports"]);
  }
  const updates = await harness.db.select().from(events).where(eq(events.action, "license.updated"));
  expect(updates).toHaveLength(3);
  expect(updates.every((event) => (event.data as { bulkId?: string }).bulkId === operation.id)).toBe(true);
  const done = await harness.db.select().from(events).where(eq(events.action, "license.bulk_applied"));
  expect(done).toHaveLength(1);
  expect(done[0]?.data).toMatchObject({ bulkId: operation.id, total: 3, changed: 3, failed: 0 });
});

test("limits are set and removed, features removed, and plans changed by selection", async () => {
  const s = await setup();
  const [first, second, third] = s.licenseIds as [string, string, string];
  expect((await s.run({ type: "setLimits", limits: { projects: 7 } }, { licenseIds: [first, second] })).changed).toBe(
    2,
  );
  expect((await s.get(first)).effective.limits).toMatchObject({ seats: 10, projects: 7 });
  expect((await s.get(third)).effective.limits).toEqual({ seats: 10 });
  expect((await s.run({ type: "removeLimits", limits: ["projects"] }, { licenseIds: [first] })).changed).toBe(1);
  expect((await s.get(first)).overrides.limits).toEqual({});
  expect((await s.get(second)).overrides.limits).toEqual({ projects: 7 });
  const removed = await s.run({ type: "removeFeatures", features: ["reports"] }, { customerIds: [s.customers[2]] });
  expect(removed.changed).toBe(1);
  expect((await s.get(third)).effective.features).toEqual([]);
  const moved = await s.run({ type: "changePlan", planId: s.team.id }, { planId: s.pro.id });
  expect(moved).toMatchObject({ total: 3, changed: 3 });
  expect((await s.get(first)).planId).toBe(s.team.id);
  const none = await s.preview({ type: "changePlan", planId: s.team.id }, { planId: s.pro.id });
  expect(none.json).toMatchObject({ total: 0 });
  const empty = await s.apply((none.json as Preview).previewToken);
  expect(empty.status).toBe(400);
});

test("suspend and resume skip licenses already there and fail on revoked ones without stopping the rest", async () => {
  const s = await setup();
  const [first, second, third] = s.licenseIds as [string, string, string];
  await harness.db.update(licenses).set({ status: "revoked" }).where(eq(licenses.id, third));
  const previewed = await s.preview({ type: "suspend" });
  expect(previewed.json).toMatchObject({ total: 3, willChange: 2, unchanged: 0 });
  expect((previewed.json as Preview).failures).toEqual([
    expect.objectContaining({ licenseId: third, code: "invalid_transition" }),
  ]);
  const applied = await s.apply((previewed.json as Preview).previewToken);
  expect(applied.status).toBe(201);
  expect(applied.json).toMatchObject({ status: "pending", processed: 0 });
  await applyPendingBulks(harness.deps);
  const done = (await harness.request(s.owner(), "GET", `/v1/licenses/bulk/${(applied.json as Operation).id}`))
    .json as Operation;
  expect(done).toMatchObject({ status: "completed", processed: 3, changed: 2, failed: 1 });
  expect(done.failures[0]).toMatchObject({ licenseId: third, code: "invalid_transition" });
  expect((await s.get(first)).status).toBe("suspended");
  expect((await s.get(third)).status).toBe("revoked");
  const resumed = await s.run({ type: "resume" }, { licenseIds: [first, second] });
  expect(resumed).toMatchObject({ changed: 2, unchanged: 0, failed: 0 });
  expect((await s.get(first)).status).toBe("active");
  const again = await s.run({ type: "resume" }, { licenseIds: [first, second, third] });
  expect(again).toMatchObject({ changed: 0, unchanged: 2, failed: 1 });
});

test("a failing license is reported with its code and the others still change", async () => {
  const s = await setup();
  const other = await harness.request(s.owner(), "POST", "/v1/plans", {
    productId: s.productId,
    slug: "old",
    name: "Old",
    features: [],
    maxActivations: 2,
  });
  const oldPlan = other.json as { id: string };
  await harness.request(s.owner(), "POST", `/v1/plans/${oldPlan.id}/archive`);
  const previewed = await s.preview({ type: "changePlan", planId: oldPlan.id });
  expect(previewed.json).toMatchObject({ total: 3, willChange: 0 });
  expect((previewed.json as Preview).failures.map((failure) => failure.code)).toEqual([
    "plan_archived",
    "plan_archived",
    "plan_archived",
  ]);
  const [first] = s.licenseIds as [string];
  await harness.db.update(licenses).set({ status: "revoked" }).where(eq(licenses.id, first));
  const operation = await s.run({ type: "addFeatures", features: ["export"] });
  expect(operation).toMatchObject({ changed: 2, failed: 1 });
});

test("a selection that changed since the preview is refused with 409 and nothing is applied", async () => {
  const s = await setup();
  const previewed = await s.preview({ type: "addFeatures", features: ["audit"] });
  const token = (previewed.json as Preview).previewToken;
  await harness.request(s.owner(), "PATCH", `/v1/licenses/${s.licenseIds[0]}`, { metadata: { note: "edited" } });
  const refused = await s.apply(token);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "bulk_selection_changed" });
  const [row] = await harness.db.select().from(licenseBulkOperations).where(eq(licenseBulkOperations.id, token));
  expect(row?.status).toBe("previewed");
  await applyPendingBulks(harness.deps);
  expect((await s.get(s.licenseIds[1] as string)).overrides.featuresAdd).toEqual([]);

  const again = await s.preview({ type: "addFeatures", features: ["audit"] });
  await harness.request(s.owner(), "POST", "/v1/licenses", {
    planId: s.pro.id,
    customerId: s.customers[0],
    contractEndsAt: new Date(harness.clock.now().getTime() + 30 * DAY).toISOString(),
  });
  const grown = await s.apply((again.json as Preview).previewToken);
  expect(grown.json).toMatchObject({ code: "bulk_selection_changed" });
});

test("a preview applies once, expires, and belongs to its vendor", async () => {
  const s = await setup();
  const previewed = await s.preview({ type: "addFeatures", features: ["audit"] });
  const token = (previewed.json as Preview).previewToken;
  expect((await s.apply(token)).status).toBe(201);
  expect((await s.apply(token)).json).toMatchObject({ code: "not_found" });
  const stale = await s.preview({ type: "addFeatures", features: ["export"] });
  harness.clock.advance(11 * 60 * 1000);
  expect((await s.apply((stale.json as Preview).previewToken)).status).toBe(404);
  const foreign = await s.preview({ type: "addFeatures", features: ["export"] });
  const stranger: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
  expect((await s.apply((foreign.json as Preview).previewToken, stranger)).status).toBe(404);
  const operation = (await s.apply(((await s.preview({ type: "resume" })).json as Preview).previewToken))
    .json as Operation;
  expect((await harness.request(stranger, "GET", `/v1/licenses/bulk/${operation.id}`)).status).toBe(404);
});

test("the cap is a setting and a selection above it is refused", async () => {
  const s = await setup();
  await harness.db.insert(instanceSettings).values({ key: "licenses.bulkMaxLicenses", value: 2 });
  const refused = await s.preview({ type: "suspend" });
  expect(refused.status).toBe(400);
  expect(refused.json).toMatchObject({ code: "invalid_request", message: expect.stringContaining("2") });
  const within = await s.preview({ type: "suspend" }, { licenseIds: s.licenseIds.slice(0, 2) });
  expect(within.status).toBe(200);
});

test("the job works through the licenses in batches of licenses.jobBatchSize and finishes once", async () => {
  const s = await setup({ count: 12 });
  await harness.db.insert(instanceSettings).values({ key: "licenses.jobBatchSize", value: 10 });
  const previewed = await s.preview({ type: "suspend" });
  const applied = await s.apply((previewed.json as Preview).previewToken);
  expect(applied.status).toBe(201);
  expect(await applyPendingBulks(harness.deps)).toBe(12);
  expect(await applyPendingBulks(harness.deps)).toBe(0);
  const done = (await harness.request(s.owner(), "GET", `/v1/licenses/bulk/${(applied.json as Operation).id}`))
    .json as Operation;
  expect(done).toMatchObject({ status: "completed", processed: 12, changed: 12 });
  const logged = await harness.db.select().from(events);
  const mine = (action: string) => logged.filter((event) => event.action === action && event.licenseId !== undefined);
  expect(
    mine("license.bulk_applied").filter((event) => (event.data as { bulkId: string }).bulkId === done.id),
  ).toHaveLength(1);
  expect(mine("license.suspended").filter((event) => s.licenseIds.includes(event.licenseId as string))).toHaveLength(
    12,
  );
});

test("modes are isolated: live licenses are out of reach of a test principal and live writes need live", async () => {
  const s = await setup({ live: true });
  const asTest = await s.preview({ type: "suspend" }, {}, s.owner({ mode: "test" }));
  expect(asTest.json).toMatchObject({ total: 0 });
  const previewed = await s.preview({ type: "suspend" });
  expect(previewed.json).toMatchObject({ total: 3 });
  const token = (previewed.json as Preview).previewToken;
  expect((await s.apply(token, s.owner({ mode: "test" }))).status).toBe(404);
  const limited = s.owner({ modeMax: "test", credential: "cli" });
  expect((await s.preview({ type: "suspend" }, {}, limited)).status).toBe(403);
  expect((await s.apply(token)).status).toBe(201);
});

test("an API key sees only the licenses of its products and needs the operate scope to suspend", async () => {
  const s = await setup();
  const secondProduct = (
    await harness.request(s.owner(), "POST", "/v1/products", { slug: `bulk-${counter++}`, name: "Other" })
  ).json as { id: string };
  const keyFor = async (productIds: string[], scopes: string[]) => {
    const created = await harness.request(s.owner(), "POST", "/v1/api-keys", { name: "bulk", scopes, productIds });
    expect(created.status).toBe(201);
    return { authorization: `Bearer ${(created.json as { secret: string }).secret}` };
  };
  const call = (headers: Record<string, string>, path: string, body: unknown, method = "POST") =>
    harness.request(null, method, path, body, { headers });
  const own = await keyFor([s.productId], ["licenses:write", "licenses:read"]);
  const other = await keyFor([secondProduct.id], ["licenses:write", "licenses:read", "licenses:operate"]);
  const edit = { selection: { productId: s.productId }, action: { type: "addFeatures", features: ["audit"] } };
  expect((await call(other, "/v1/licenses/bulk/preview", edit)).status).toBe(404);
  const mine = await call(own, "/v1/licenses/bulk/preview", edit);
  expect(mine.status).toBe(200);
  expect(mine.json).toMatchObject({ total: 3 });
  const suspend = { selection: { productId: s.productId }, action: { type: "suspend" } };
  expect((await call(own, "/v1/licenses/bulk/preview", suspend)).status).toBe(403);
  const token = (mine.json as Preview).previewToken;
  expect((await call(other, "/v1/licenses/bulk", { previewToken: token }, "POST")).status).toBe(404);
  const applied = await call(own, "/v1/licenses/bulk", { previewToken: token });
  expect(applied.status).toBe(201);
  const id = (applied.json as Operation).id;
  expect((await call(other, `/v1/licenses/bulk/${id}`, undefined, "GET")).status).toBe(404);
  expect((await call(own, `/v1/licenses/bulk/${id}`, undefined, "GET")).status).toBe(200);
});

test("the retention job deletes finished and expired previews older than the setting and keeps the rest", async () => {
  const s = await setup({ count: 1 });
  const [license] = await harness.db
    .select()
    .from(licenses)
    .where(eq(licenses.id, s.licenseIds[0] as string));
  const ctx = fixtureContextOf(harness, "bulk-retention", { vendorId: s.vendorId, productId: s.productId });
  const old = new Date(harness.clock.now().getTime() - 100 * DAY);
  const recent = new Date(harness.clock.now().getTime() - 10 * DAY);
  const stale = { license: license as typeof licenses.$inferSelect };
  await makeLicenseBulkOperation(ctx, { ...stale, id: "bulk_old_done", status: "completed", createdAt: old });
  await makeLicenseBulkOperation(ctx, { ...stale, id: "bulk_old_preview", status: "previewed", createdAt: old });
  await makeLicenseBulkOperation(ctx, { ...stale, id: "bulk_old_running", status: "running", createdAt: old });
  await makeLicenseBulkOperation(ctx, { ...stale, id: "bulk_recent_done", status: "completed", createdAt: recent });
  expect(await pruneBulkOperations(harness.deps)).toBe(2);
  const left = await harness.db.select({ id: licenseBulkOperations.id }).from(licenseBulkOperations);
  expect(left.map((row) => row.id).sort()).toEqual(["bulk_old_running", "bulk_recent_done"]);
});
