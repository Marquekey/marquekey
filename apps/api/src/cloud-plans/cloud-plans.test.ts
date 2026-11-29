import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { activations } from "@marquekey/db/activations";
import { cloudPlans, cloudPlanVersions, vendorPlans } from "@marquekey/db/cloud-plans";
import { activeLicenseSnapshots } from "@marquekey/db/cloud-usage";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { instanceSettings } from "@marquekey/db/settings";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, type FixtureContext } from "@marquekey/db/testing/fixtures";
import { type LicenseRow, makeLicense, makeLicenseDocument } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { vendors } from "@marquekey/db/vendors";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { AppError } from "../infra/errors.ts";
import { useHarness } from "../infra/testing.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import { countActiveLicenses } from "./cloud-plans.active.ts";
import { assertCheckoutAllowed, assertNewSaleAllowed, isNewSaleAllowed } from "./cloud-plans.checkout.ts";
import { assertNewLiveLicensesAllowed, assertWithinPlan } from "./cloud-plans.limits.ts";
import { planIdOfKey } from "./cloud-plans.service.ts";
import { refreshActiveLicenses, snapshotActiveLicenses } from "./cloud-plans.snapshot.ts";

const harness = useHarness("cloud_plans");
let seeds = 0;

async function openCloud() {
  await seedProfile(harness.deps, "cloud");
}

async function vendorOnPlan(planKey: string, limit?: number) {
  seeds += 1;
  const ctx = createFixtureContext(harness.sql, { seed: `cloud-plans:${seeds}`, tenant: { mode: "live" } });
  await makeVendor(ctx);
  await makeProduct(ctx);
  const planId = await harness.db.transaction((tx) => planIdOfKey(tx, planKey));
  if (!planId) {
    throw new Error(`plan ${planKey} is not seeded`);
  }
  await harness.db.insert(vendorPlans).values({ vendorId: ctx.tenant.vendorId, planId, assignedBy: "operator" });
  if (limit !== undefined) {
    await harness.db
      .update(cloudPlanVersions)
      .set({ maxActiveLicenses: limit })
      .where(eq(cloudPlanVersions.planId, planId));
  }
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  return { ctx, vendorId: ctx.tenant.vendorId, planId, plan, customer };
}

type World = Awaited<ReturnType<typeof vendorOnPlan>>;

async function liveLicense(world: World, over: Partial<LicenseRow> = {}, ctx: FixtureContext = world.ctx) {
  return makeLicense(ctx, { plan: world.plan, customer: world.customer, ...over });
}

async function withDocument(world: World, license: LicenseRow, iat: Date) {
  return makeLicenseDocument(world.ctx, { license, kid: "k1", iat, exp: addDays(iat, 400) });
}

async function withSeen(world: World, license: LicenseRow, lastSeenAt: Date, over: Record<string, unknown> = {}) {
  return makeActivation(world.ctx, { license, lastSeenAt, ...over });
}

async function setPlanLimit(planId: string, limit: number) {
  await harness.db
    .update(cloudPlanVersions)
    .set({ maxActiveLicenses: limit })
    .where(eq(cloudPlanVersions.planId, planId));
}

async function overSinceOf(vendorId: string) {
  const [row] = await harness.db.select().from(vendorPlans).where(eq(vendorPlans.vendorId, vendorId));
  return row?.overLimitSince ?? null;
}

async function noticesOf(vendorId: string) {
  return harness.db.select().from(notificationEvents).where(eq(notificationEvents.vendorId, vendorId));
}

async function failure(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("it did not fail");
}

test("the seeded plans carry the capabilities of 4.5 and none is for the operator", async () => {
  await openCloud();
  const rows = await harness.db
    .select({ key: cloudPlans.key, capabilities: cloudPlanVersions.capabilities })
    .from(cloudPlans)
    .innerJoin(cloudPlanVersions, eq(cloudPlanVersions.planId, cloudPlans.id));
  const byKey = new Map(rows.map((row) => [row.key, new Set(row.capabilities)]));
  expect([...byKey.keys()].sort()).toEqual(["dev", "enterprise", "growth", "internal", "scale", "starter"]);
  for (const key of ["dev", "starter", "growth"]) {
    expect([...(byKey.get(key) ?? [])].sort()).toEqual(["data.portability", "usage.metering"]);
  }
  for (const key of ["scale", "enterprise", "internal"]) {
    const capabilities = byKey.get(key) ?? new Set();
    expect(capabilities.has("trust.kms")).toBe(false);
    expect(capabilities.has("instance.ha")).toBe(false);
    expect(capabilities.has("billing.stripePanel")).toBe(false);
    for (const name of [
      "products.environments",
      "licenses.floating",
      "activations.airgapped",
      "trust.rotation",
      "brands.multiple",
      "resellers.issuers",
      "resellers.brands",
      "resellers.reports",
      "reports.advanced",
      "events.siem",
      "audit.advanced",
      "auth.sso",
      "auth.productRoles",
      "store.providers",
      "distribution.artifacts",
      "usage.metering",
      "data.portability",
    ]) {
      expect(capabilities.has(name)).toBe(true);
    }
  }
});

test("an active license is a live one with a recent document or a recent heartbeat, counted once", async () => {
  await openCloud();
  const world = await vendorOnPlan("starter");
  const now = harness.clock.now();
  const day = (days: number) => addDays(now, -days);
  const byDocument = await liveLicense(world);
  await withDocument(world, byDocument, day(10));
  const oldDocument = await liveLicense(world);
  await withDocument(world, oldDocument, day(200));
  const byHeartbeat = await liveLicense(world);
  await withDocument(world, byHeartbeat, day(200));
  await withSeen(world, byHeartbeat, day(2));
  const both = await liveLicense(world);
  await withDocument(world, both, day(1));
  await withSeen(world, both, day(1));
  const revokedWithDocument = await liveLicense(world, { status: "revoked" });
  await withDocument(world, revokedWithDocument, day(5));
  const revokedWithHeartbeat = await liveLicense(world, { status: "revoked" });
  await withSeen(world, revokedWithHeartbeat, day(1));
  const deactivated = await liveLicense(world);
  await withSeen(world, deactivated, day(1), { status: "deactivated", deactivatedAt: day(1) });
  const staleHeartbeat = await liveLicense(world);
  await withSeen(world, staleHeartbeat, day(120));
  const testCtx = createFixtureContext(harness.sql, {
    seed: "cloud-plans:test-mode",
    tenant: { ...world.ctx.tenant, mode: "test" },
  });
  const testLicense = await makeLicense(testCtx, {
    plan: await makePlan(testCtx),
    customer: await makeCustomer(testCtx),
  });
  await makeLicenseDocument(testCtx, { license: testLicense, kid: "k1", iat: day(1), exp: addDays(now, 400) });
  const active = await countActiveLicenses(harness.db, world.vendorId, now);
  expect(active.total).toBe(4);
  expect(active.byProduct.get(world.ctx.tenant.productId)).toBe(4);
});

test("a long-lived document with a daily heartbeat counts; the window is the setting", async () => {
  await openCloud();
  const world = await vendorOnPlan("starter");
  const now = harness.clock.now();
  const license = await liveLicense(world);
  await withDocument(world, license, addDays(now, -300));
  const seen = await withSeen(world, license, addDays(now, -1));
  await harness.db
    .update(activations)
    .set({ lastSeenAt: addDays(now, -40) })
    .where(eq(activations.id, seen.id));
  expect((await countActiveLicenses(harness.db, world.vendorId, now)).total).toBe(1);
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.activeLicenses.windowDays", value: 30, updatedAt: now })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 30 } });
  expect((await countActiveLicenses(harness.db, world.vendorId, now)).total).toBe(0);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "cloud.activeLicenses.windowDays"));
});

test("5.3.1: 80% warns, 100% starts the clock, the grace ends, a bigger plan or fewer licenses clear it", async () => {
  await openCloud();
  const world = await vendorOnPlan("dev");
  await setPlanLimit(world.planId, 5);
  const start = harness.clock.now();
  const licensesOf: LicenseRow[] = [];
  for (let index = 0; index < 4; index += 1) {
    const license = await liveLicense(world);
    await withDocument(world, license, start);
    licensesOf.push(license);
  }
  await refreshActiveLicenses(harness.deps, world.vendorId);
  expect(await overSinceOf(world.vendorId)).toBeNull();
  let notices = await noticesOf(world.vendorId);
  expect(notices.map((notice) => (notice.data as { percent: number }).percent)).toEqual([80]);
  await assertNewLiveLicensesAllowed(harness.db, { vendorId: world.vendorId, mode: "live" }, harness.clock.now());
  const [snapshot] = await harness.db
    .select()
    .from(activeLicenseSnapshots)
    .where(eq(activeLicenseSnapshots.vendorId, world.vendorId));
  expect(snapshot?.activeLicenses).toBe(4);

  await refreshActiveLicenses(harness.deps, world.vendorId);
  expect(await noticesOf(world.vendorId)).toHaveLength(1);

  const fifth = await liveLicense(world);
  await withDocument(world, fifth, start);
  harness.clock.advance(60_000);
  await refreshActiveLicenses(harness.deps, world.vendorId);
  const since = await overSinceOf(world.vendorId);
  expect(since?.getTime()).toBe(harness.clock.now().getTime());
  notices = await noticesOf(world.vendorId);
  expect(notices.map((notice) => (notice.data as { percent: number }).percent).sort()).toEqual([100, 80]);
  expect(
    (
      await harness.db
        .select()
        .from(events)
        .where(and(eq(events.vendorId, world.vendorId), eq(events.action, "vendor.over_limit")))
    ).length,
  ).toBe(1);
  const rows = await harness.db
    .select()
    .from(activeLicenseSnapshots)
    .where(eq(activeLicenseSnapshots.vendorId, world.vendorId));
  expect(rows.map((row) => [row.productId, row.activeLicenses]).sort()).toEqual(
    [
      [null, 5],
      [world.ctx.tenant.productId, 5],
    ].sort(),
  );

  harness.clock.advance(29 * 86_400_000);
  await assertNewLiveLicensesAllowed(harness.db, { vendorId: world.vendorId, mode: "live" }, harness.clock.now());
  harness.clock.advance(86_400_000);
  const blocked = await failure(() =>
    assertNewLiveLicensesAllowed(harness.db, { vendorId: world.vendorId, mode: "live" }, harness.clock.now()),
  );
  expect(blocked.code).toBe("plan_limit_reached");
  expect(blocked.extra).toEqual({ limit: "activeLicenses", max: 5 });
  await assertNewLiveLicensesAllowed(harness.db, { vendorId: world.vendorId, mode: "test" }, harness.clock.now());

  const growthId = await harness.db.transaction((tx) => planIdOfKey(tx, "growth"));
  await harness.db
    .update(vendorPlans)
    .set({ planId: growthId ?? "" })
    .where(eq(vendorPlans.vendorId, world.vendorId));
  await refreshActiveLicenses(harness.deps, world.vendorId);
  expect(await overSinceOf(world.vendorId)).toBeNull();
  await assertNewLiveLicensesAllowed(harness.db, { vendorId: world.vendorId, mode: "live" }, harness.clock.now());
});

test("5.3.1: licenses leaving the window lower the usage and clear the exceso", async () => {
  await openCloud();
  const world = await vendorOnPlan("dev");
  await setPlanLimit(world.planId, 2);
  const now = harness.clock.now();
  for (let index = 0; index < 2; index += 1) {
    await withDocument(world, await liveLicense(world), now);
  }
  await refreshActiveLicenses(harness.deps, world.vendorId);
  expect(await overSinceOf(world.vendorId)).not.toBeNull();
  harness.clock.advance(100 * 86_400_000);
  await refreshActiveLicenses(harness.deps, world.vendorId);
  expect(await overSinceOf(world.vendorId)).toBeNull();
});

test("the grace is a setting and the clock is injected", async () => {
  await openCloud();
  const world = await vendorOnPlan("dev");
  await setPlanLimit(world.planId, 1);
  await withDocument(world, await liveLicense(world), harness.clock.now());
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.overLimit.graceDays", value: 7, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 7 } });
  await refreshActiveLicenses(harness.deps, world.vendorId);
  const live = { vendorId: world.vendorId, mode: "live" };
  const since = harness.clock.now();
  await assertNewLiveLicensesAllowed(harness.db, live, addDays(since, 6));
  expect((await failure(() => assertNewLiveLicensesAllowed(harness.db, live, addDays(since, 7)))).code).toBe(
    "plan_limit_reached",
  );
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "cloud.overLimit.graceDays"));
});

test("a sale of a new license is stopped when the checkout opens, with a notice for the vendor", async () => {
  await openCloud();
  const world = await vendorOnPlan("dev");
  await setPlanLimit(world.planId, 1);
  await withDocument(world, await liveLicense(world), harness.clock.now());
  await refreshActiveLicenses(harness.deps, world.vendorId);
  const scope = { vendorId: world.vendorId, mode: "live" };
  await assertNewSaleAllowed(harness.deps, scope);
  harness.clock.advance(31 * 86_400_000);
  await refreshActiveLicenses(harness.deps, world.vendorId);
  const stopped = await failure(() => assertNewSaleAllowed(harness.deps, scope));
  expect(stopped.code).toBe("checkout_unavailable");
  const critical = (await noticesOf(world.vendorId)).filter((notice) => notice.severity === "critical");
  expect(critical.length).toBeGreaterThan(0);
  expect(await isNewSaleAllowed(harness.deps, scope)).toBe(false);
  await assertCheckoutAllowed(harness.deps, scope);
  await assertNewSaleAllowed(harness.deps, { vendorId: world.vendorId, mode: "test" });
  expect(await isNewSaleAllowed(harness.deps, { vendorId: world.vendorId, mode: "test" })).toBe(true);
  await harness.db.update(vendors).set({ status: "restricted" }).where(eq(vendors.id, world.vendorId));
  expect((await failure(() => assertNewSaleAllowed(harness.deps, scope))).code).toBe("checkout_unavailable");
  await assertCheckoutAllowed(harness.deps, scope);
});

test("products, domains and users stop at the plan, what exists stays, and nothing counts without enforcement", async () => {
  await openCloud();
  const world = await vendorOnPlan("dev");
  const withinPlan = (limit: "products" | "domains") =>
    harness.db.transaction((tx) => assertWithinPlan(tx, { vendorId: world.vendorId, limit }, harness.clock.now()));
  expect((await failure(() => withinPlan("products"))).code).toBe("plan_limit_reached");
  expect((await failure(() => withinPlan("domains"))).code).toBe("plan_limit_reached");
  const members = (exceptUserId: string) =>
    harness.db.transaction((tx) =>
      assertWithinPlan(tx, { vendorId: world.vendorId, limit: "users", exceptUserId }, harness.clock.now()),
    );
  await members("usr_new");
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.plans.enforced", value: false, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: false } });
  await withinPlan("domains");
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.plans.enforced", value: true, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: true } });
});

test("a vendor above its product limit through the API gets plan_limit_reached with the limit", async () => {
  await openCloud();
  const world = await vendorOnPlan("dev");
  const owner = { vendorId: world.vendorId, mode: "test" as const, resellerId: null };
  const create = (slug: string) => harness.request(owner, "POST", "/v1/products", { slug, name: slug });
  const listed = await harness.request(owner, "GET", "/v1/products");
  const existing = { items: ((listed.json as { data?: unknown[] }).data ?? []) as unknown[] };
  for (let index = existing.items.length; index < 1; index += 1) {
    expect((await create(`plan-p-${index}`)).status).toBe(201);
  }
  const refused = await create("plan-p-over");
  expect(refused.status).toBe(409);
  expect((refused.json as { code: string; limit: string }).code).toBe("plan_limit_reached");
  expect((refused.json as { limit: string }).limit).toBe("products");
});

test("unarchiving a product past the product limit of the plan gets plan_limit_reached", async () => {
  await openCloud();
  const world = await vendorOnPlan("dev");
  const owner = { vendorId: world.vendorId, mode: "test" as const, resellerId: null };
  const create = (slug: string) => harness.request(owner, "POST", "/v1/products", { slug, name: slug });
  const listed = await harness.request(owner, "GET", "/v1/products");
  const existing = ((listed.json as { data?: { id: string }[] }).data ?? []).length;
  for (let index = existing; index < 1; index += 1) {
    expect((await create(`unarchive-p-${index}`)).status).toBe(201);
  }
  const all = (await harness.request(owner, "GET", "/v1/products")).json as { data: { id: string }[] };
  const archivedId = all.data[0]?.id ?? "";
  expect((await harness.request(owner, "POST", `/v1/products/${archivedId}/archive`)).status).toBe(200);
  expect((await create("unarchive-p-over")).status).toBe(201);
  const refused = await harness.request(owner, "POST", `/v1/products/${archivedId}/unarchive`);
  expect(refused.status).toBe(409);
  expect(refused.json as { code: string; limit: string }).toMatchObject({
    code: "plan_limit_reached",
    limit: "products",
  });
});

test("the owner takes the only seat of the Dev plan, so inviting someone gets plan_limit_reached with the limit", async () => {
  await openCloud();
  const world = await vendorOnPlan("dev");
  const owner = { vendorId: world.vendorId, mode: "test" as const, resellerId: null, role: "owner" as const };
  const refused = await harness.request(owner, "POST", "/v1/invitations", {
    email: "peer@example.test",
    role: "admin",
  });
  expect(refused.status).toBe(409);
  expect(refused.json as { code: string; limit: string; max: number }).toMatchObject({
    code: "plan_limit_reached",
    limit: "users",
    max: 1,
  });
  const starter = await vendorOnPlan("starter");
  const allowed = { vendorId: starter.vendorId, mode: "test" as const, resellerId: null, role: "owner" as const };
  const sent = await harness.request(allowed, "POST", "/v1/invitations", { email: "peer@example.test", role: "admin" });
  expect(sent.status).toBe(201);
});

test("the snapshot job runs only in cloud and covers every vendor with a plan", async () => {
  await openCloud();
  const world = await vendorOnPlan("starter");
  await withDocument(world, await liveLicense(world), harness.clock.now());
  expect(await snapshotActiveLicenses(harness.apiDeps)).toBeGreaterThan(0);
  const [row] = await harness.db
    .select()
    .from(activeLicenseSnapshots)
    .where(eq(activeLicenseSnapshots.vendorId, world.vendorId));
  expect(row?.activeLicenses).toBe(1);
  await harness.db
    .update(instanceSettings)
    .set({ value: "selfhosted" })
    .where(eq(instanceSettings.key, "instance.profile"));
  expect(await snapshotActiveLicenses(harness.apiDeps)).toBe(0);
  await harness.db.update(instanceSettings).set({ value: "cloud" }).where(eq(instanceSettings.key, "instance.profile"));
});

test("only the creation of new live licenses asks for the live brake outside the checkout", () => {
  const root = join(import.meta.dir, "..");
  const callers: string[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) {
      continue;
    }
    const path = join(entry.parentPath, entry.name);
    if (/assertNewLiveLicensesAllowed/.test(readFileSync(path, "utf8"))) {
      callers.push(path.slice(root.length + 1));
    }
  }
  expect(callers.sort()).toEqual([
    "cloud-data/cloud-data.import.snapshot.ts",
    "cloud-plans/cloud-plans.limits.ts",
    "licenses/licenses.service.ts",
    "licenses/licenses.trial.ts",
  ]);
});
