import { beforeAll, expect, test } from "bun:test";
import { vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { cloudPlanVersions, vendorPlans } from "@marquekey/db/cloud-plans";
import { notificationEvents } from "@marquekey/db/notifications";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { type BillingLab, openBillingLab } from "../cloud-billing/test/cloud-billing.lab.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { appliedPlanOf, currentPlanVersionOf, planQuotaOf } from "./cloud-plans.service.ts";

const harness = useHarness("cloud_plans_edit");
let lab: BillingLab;
const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R1",
  mode: "test",
  resellerId: null,
  role: "owner",
  isOperator: true,
};

type Json = Record<string, unknown>;
type Version = {
  maxActiveLicenses: number;
  maxProducts: number;
  maxUsers: number;
  maxDomains: number;
  capabilities: string[];
  limits: Record<string, number>;
  quotas: Record<string, number>;
  poweredBy: boolean;
  customDomains: boolean;
  applies: string;
  effectiveFrom: string;
  isPending: boolean;
};
type CatalogPlan = { id: string; planKey: string; kind: string; archivedAt: string | null; versions: Version[] };

const codeOf = (response: { json: unknown }) => (response.json as { code?: string } | null)?.code;

beforeAll(async () => {
  lab = await openBillingLab(harness);
  await lab.insertKey();
});

async function catalogPlan(planKey: string): Promise<CatalogPlan> {
  const response = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/billing/plans");
  expect(response.status).toBe(200);
  const plan = (response.json as { data: CatalogPlan[] }).data.find((candidate) => candidate.planKey === planKey);
  if (!plan) {
    throw new Error(`the plan ${planKey} is not in the catalog`);
  }
  return plan;
}

function editable(version: Version) {
  const { applies: _applies, effectiveFrom: _from, isPending: _pending, ...rest } = version as Version & Json;
  const { id: _id, announcedAt: _announced, ...input } = rest as Json;
  return input as Omit<Version, "applies" | "effectiveFrom" | "isPending">;
}

async function customPlan(planKey: string, copyFrom = "starter") {
  const response = await lab.client.request(OPERATOR, "POST", "/v1/cloud/operator/plans", {
    copyFromPlanId: await lab.planId(copyFrom),
    planKey,
    name: `Custom ${planKey}`,
  });
  expect(response.status).toBe(200);
  return response.json as CatalogPlan;
}

async function newVersion(plan: CatalogPlan, change: Partial<Version>) {
  const current = plan.versions.find((version) => !version.isPending) as Version;
  harness.clock.advance(1_000);
  return lab.client.request(OPERATOR, "POST", `/v1/cloud/operator/plans/${plan.id}/versions`, {
    ...editable(current),
    ...change,
  });
}

test("a custom plan copies the version in force of another plan and the operator assigns it", async () => {
  const plan = await customPlan("acme-custom");
  expect(plan).toMatchObject({ planKey: "acme-custom", kind: "custom" });
  const starter = await catalogPlan("starter");
  expect(editable(plan.versions[0] as Version)).toEqual(editable(starter.versions[0] as Version));
  expect(plan.versions[0]?.applies).toBe("immediate");
  const owner = await lab.vendorOn();
  const assigned = await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${owner.vendorId}/plan`, {
    planKey: "acme-custom",
  });
  expect(assigned.status).toBe(200);
  expect((await appliedPlanOf(harness.db, owner.vendorId, FIXED_NOW))?.planId).toBe(plan.id);
  const billing = await lab.client.request(owner, "GET", "/v1/cloud/billing");
  expect(billing.json).toMatchObject({ plan: { isManagedByOperator: true } });
  const again = await lab.client.request(OPERATOR, "POST", "/v1/cloud/operator/plans", {
    copyFromPlanId: await lab.planId("growth"),
    planKey: "acme-custom",
    name: "Again",
  });
  expect([again.status, codeOf(again)]).toEqual([409, "plan_exists"]);
});

test("the catalog tells the notice days a lowering waits", async () => {
  const response = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/billing/plans");
  expect((response.json as { noticeDays: number }).noticeDays).toBe(30);
});

test("raising a limit applies right away to every vendor on the plan and tells nobody", async () => {
  const plan = await customPlan("raise-custom");
  const owner = await lab.vendorOn();
  await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${owner.vendorId}/plan`, {
    planKey: "raise-custom",
  });
  const response = await newVersion(plan, {
    maxProducts: 40,
    capabilities: ["usage.metering", "data.portability", "auth.sso"],
  });
  expect(response.status).toBe(200);
  const latest = (response.json as CatalogPlan).versions[0];
  expect(latest).toMatchObject({ applies: "immediate", maxProducts: 40, isPending: false });
  const now = harness.clock.now();
  expect((await appliedPlanOf(harness.db, owner.vendorId, now))?.maxProducts).toBe(40);
  expect((await currentPlanVersionOf(harness.db, owner.vendorId, now))?.capabilities.has("auth.sso")).toBe(true);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, owner.vendorId), eq(notificationEvents.type, "vendor.plan_edited")));
  expect(notices).toEqual([]);
});

test("a version that applies right away settles the vendors that were over the limit of active licenses", async () => {
  const plan = await customPlan("settle-custom");
  const owner = await lab.vendorOn();
  await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${owner.vendorId}/plan`, {
    planKey: "settle-custom",
  });
  await harness.db
    .update(vendorPlans)
    .set({ overLimitSince: addDays(harness.clock.now(), -3) })
    .where(eq(vendorPlans.vendorId, owner.vendorId));
  const current = await catalogPlan("settle-custom");
  const response = await newVersion(current, { maxActiveLicenses: (plan.versions[0]?.maxActiveLicenses ?? 0) + 100 });
  expect((response.json as CatalogPlan).versions[0]?.applies).toBe("immediate");
  const [row] = await harness.db.select().from(vendorPlans).where(eq(vendorPlans.vendorId, owner.vendorId));
  expect(row?.overLimitSince).toBeNull();
});

test("lowering something applies from the first period of each vendor after the notice days and tells them", async () => {
  const plan = await customPlan("lower-custom");
  const calendar = await lab.vendorOn();
  const billed = await lab.vendorOn();
  for (const owner of [calendar, billed]) {
    await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${owner.vendorId}/plan`, {
      planKey: "lower-custom",
    });
  }
  await harness.db.insert(vendorSubscriptions).values({
    vendorId: billed.vendorId,
    stripeCustomerId: `cus_lower_${billed.vendorId.slice(-6)}`,
    status: "canceled",
    currentPeriodStart: new Date("2026-01-20T00:00:00.000Z"),
    currentPeriodEnd: new Date("2026-02-20T00:00:00.000Z"),
  });
  const before = (await appliedPlanOf(harness.db, calendar.vendorId, FIXED_NOW))?.maxProducts ?? 0;
  const quota = (plan.versions[0] as Version).quotas["quotas.apiRequestsPerMinute"] ?? 0;
  const response = await newVersion(plan, {
    maxProducts: before - 1,
    quotas: { ...(plan.versions[0] as Version).quotas, "quotas.apiRequestsPerMinute": quota - 60 },
  });
  expect(response.status).toBe(200);
  const pending = (response.json as CatalogPlan).versions[0];
  const effectiveFrom = addDays(harness.clock.now(), 30);
  expect(pending).toMatchObject({
    applies: "next_period",
    isPending: true,
    effectiveFrom: effectiveFrom.toISOString(),
  });
  const products = async (vendorId: string, at: Date) => (await appliedPlanOf(harness.db, vendorId, at))?.maxProducts;
  expect(await products(calendar.vendorId, FIXED_NOW)).toBe(before);
  expect(await products(calendar.vendorId, addDays(effectiveFrom, 0.5))).toBe(before);
  const february = new Date("2026-02-01T00:00:00.000Z");
  expect(await products(calendar.vendorId, february)).toBe(before - 1);
  expect(await planQuotaOf(harness.db, calendar.vendorId, "quotas.apiRequestsPerMinute", february)).toBe(quota - 60);
  expect(await products(billed.vendorId, new Date("2026-02-05T00:00:00.000Z"))).toBe(before);
  expect(await products(billed.vendorId, new Date("2026-02-21T00:00:00.000Z"))).toBe(before - 1);
  for (const owner of [calendar, billed]) {
    const notices = await harness.db
      .select()
      .from(notificationEvents)
      .where(and(eq(notificationEvents.vendorId, owner.vendorId), eq(notificationEvents.type, "vendor.plan_edited")));
    expect(notices.map((notice) => notice.data)).toEqual([
      { planName: "Custom lower-custom", effectiveFrom: effectiveFrom.toISOString() },
    ]);
  }
});

test("while a lowering still rolls out, a later version that keeps it waits for the next period too", async () => {
  const plan = await customPlan("rolling-custom");
  const first = plan.versions[0] as Version;
  const lowered = await newVersion(plan, { maxUsers: first.maxUsers - 1 });
  expect((lowered.json as CatalogPlan).versions[0]?.applies).toBe("next_period");
  harness.clock.advance(31 * 86_400_000);
  const rolling = await catalogPlan("rolling-custom");
  const raised = await newVersion(rolling, { maxProducts: first.maxProducts + 5 });
  expect((raised.json as CatalogPlan).versions[0]).toMatchObject({
    applies: "next_period",
    maxUsers: first.maxUsers - 1,
    maxProducts: first.maxProducts + 5,
  });
});

test("a new version replaces one that has not started yet", async () => {
  const plan = await customPlan("replace-custom");
  const lowered = await newVersion(plan, { maxUsers: 1 });
  expect((lowered.json as CatalogPlan).versions[0]).toMatchObject({ applies: "next_period", maxUsers: 1 });
  const raised = await newVersion(plan, { maxUsers: 50 });
  const versions = (raised.json as CatalogPlan).versions;
  expect(versions.map((version) => [version.applies, version.maxUsers])).toEqual([
    ["immediate", 50],
    ["immediate", (plan.versions[0] as Version).maxUsers],
  ]);
  const stored = await harness.db.select().from(cloudPlanVersions).where(eq(cloudPlanVersions.planId, plan.id));
  expect(stored.length).toBe(2);
});

test("a version only takes capabilities and limit keys a vendor can have", async () => {
  const plan = await customPlan("check-custom");
  const instanceOnly = await newVersion(plan, { capabilities: ["billing.stripePanel"] });
  expect([instanceOnly.status, codeOf(instanceOnly)]).toEqual([400, "invalid_request"]);
  const kms = await newVersion(plan, { limits: { "kms.keys": 2 } });
  expect([kms.status, codeOf(kms)]).toEqual([400, "invalid_request"]);
});

test("a version cannot drop the capabilities every cloud plan has", async () => {
  const plan = await customPlan("base-custom");
  const current = plan.versions.find((version) => !version.isPending) as Version;
  const withoutPortability = current.capabilities.filter((capability) => capability !== "data.portability");
  const dropped = await newVersion(plan, { capabilities: withoutPortability });
  expect([dropped.status, codeOf(dropped)]).toEqual([400, "invalid_request"]);
});

test("an archived plan stays with the vendors on it but is no longer offered nor assignable", async () => {
  const owner = await lab.vendorOn("growth");
  const growth = await catalogPlan("growth");
  const archived = await lab.client.request(OPERATOR, "POST", `/v1/cloud/operator/plans/${growth.id}/archive`);
  expect(archived.status).toBe(200);
  expect((archived.json as CatalogPlan).archivedAt).not.toBeNull();
  expect((await appliedPlanOf(harness.db, owner.vendorId, FIXED_NOW))?.planId).toBe(growth.id);
  const other = await lab.vendorOn();
  const billing = await lab.client.request(other, "GET", "/v1/cloud/billing");
  const offered = (billing.json as { plans: { id: string }[] }).plans.map((plan) => plan.id);
  expect(offered).not.toContain(growth.id);
  const assign = await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${other.vendorId}/plan`, {
    planKey: "growth",
  });
  expect(assign.status).toBe(404);
  const dev = await catalogPlan("dev");
  const refused = await lab.client.request(OPERATOR, "POST", `/v1/cloud/operator/plans/${dev.id}/archive`);
  expect([refused.status, codeOf(refused)]).toEqual([409, "invalid_transition"]);
});

test("the cloud seeds a yearly price with 20% off and the internal plan, which nobody can buy", async () => {
  const starter = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/billing/prices");
  const rows = (starter.json as { data: { planName: string; kind: string; prices: Json[] }[] }).data;
  expect(rows.find((row) => row.planName === "Starter")?.prices).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ interval: "month", amount: 2_900 }),
      expect.objectContaining({ interval: "year", amount: 27_840 }),
    ]),
  );
  const internal = await catalogPlan("internal");
  expect(internal).toMatchObject({ kind: "internal", isPublic: false, isSelfService: false });
  const owner = await lab.vendorOn();
  const billing = await lab.client.request(owner, "GET", "/v1/cloud/billing");
  expect((billing.json as { plans: { id: string }[] }).plans.map((plan) => plan.id)).not.toContain(internal.id);
});
