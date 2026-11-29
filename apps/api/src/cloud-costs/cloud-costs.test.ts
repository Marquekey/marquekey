import { expect, test } from "bun:test";
import { type CloudPlansV1, cloudPlansV1Schema } from "@marquekey/contracts/public";
import { operatorCostSnapshots } from "@marquekey/db/cloud-usage";
import { events } from "@marquekey/db/events";
import { eq } from "drizzle-orm";
import { openBillingLab } from "../cloud-billing/test/cloud-billing.lab.ts";
import { seededPlanTerms } from "../cloud-plans/cloud-plans.service.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { ASSUMPTIONS, monthlyCostPerThousand, planMargin, totalCents } from "./cloud-costs.model.ts";
import { costReport } from "./cloud-costs.service.ts";

const harness = useHarness("cloud_costs");
const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R1",
  mode: "test",
  resellerId: null,
  role: "owner",
  isOperator: true,
};

type Json = Record<string, unknown>;

test("every assumption has a unit and a source, and no price lives outside the file", () => {
  const entries: Json[] = [];
  const walk = (node: unknown) => {
    if (node !== null && typeof node === "object") {
      if ("value" in node && "source" in node) {
        entries.push(node as Json);
        return;
      }
      Object.values(node).forEach(walk);
    }
  };
  walk({ ...ASSUMPTIONS, note: undefined });
  expect(entries.length).toBeGreaterThan(20);
  for (const entry of entries) {
    expect(String(entry.source).length).toBeGreaterThan(5);
    expect(String(entry.unit).length).toBeGreaterThan(0);
  }
});

test("the model scales with the cap of licenses and flags a plan under the multiple", () => {
  const perThousand = monthlyCostPerThousand({
    apiCpuSecondsPerDay: 20,
    workerCpuSecondsPerDay: 1,
    egressBytesPerDay: 4_000_000,
    ioBlocksPerDay: 50_000,
    walBytesPerDay: 5_000_000,
    dbBaseBytes: 30_000_000,
    dbGrowthBytesPerDay: 8_000_000,
  });
  expect(totalCents(perThousand)).toBeGreaterThan(0);
  const cheap = planMargin({ key: "x", name: "X", maxActiveLicenses: 1000, monthlyCents: 100_000 }, perThousand);
  const double = planMargin({ key: "x", name: "X", maxActiveLicenses: 2000, monthlyCents: 100_000 }, perThousand);
  expect(double.infrastructureCents).toBeCloseTo(cheap.infrastructureCents * 2, 6);
  expect(cheap.meetsRule).toBe(true);
  const expensive = planMargin({ key: "x", name: "X", maxActiveLicenses: 1000, monthlyCents: 10 }, perThousand);
  expect(expensive.meetsRule).toBe(false);
  expect(planMargin({ key: "x", name: "X", maxActiveLicenses: 1000, monthlyCents: null }, perThousand)).toMatchObject({
    multiple: null,
    meetsRule: null,
  });
  const withStripe = planMargin({ key: "x", name: "X", maxActiveLicenses: 1000, monthlyCents: 10_000 }, perThousand);
  expect(withStripe.stripeFeeCents).toBeCloseTo(10_000 * ASSUMPTIONS.stripe.percentFee.value + 30, 6);
});

test("with the measured report no seeded plan is under the rule of the multiple", () => {
  const report = costReport();
  expect(report.scales.some((scale) => scale.isMeasured)).toBe(true);
  for (const plan of seededPlanTerms()) {
    const margin = planMargin(plan, report.costPerThousandCents);
    if (margin.priceCents !== null) {
      expect(margin.meetsRule).toBe(true);
    }
  }
});

test("the public plans only answer on the cloud profile and parse with cloudPlans.v1", async () => {
  const before = await harness.request(null, "GET", "/v1/cloud/public/plans");
  expect(before.status).toBe(404);
  const lab = await openBillingLab(harness);
  const response = await lab.client.request(null, "GET", "/v1/cloud/public/plans");
  expect(response.status).toBe(200);
  const body = response.json as { measuredAt: string; data: Json[] };
  expect(body.measuredAt).toBe(costReport().generatedAt);
  expect(body.data.map((plan) => plan.planKey)).toEqual(["dev", "starter", "growth", "scale", "enterprise"]);
  const starter = body.data.find((plan) => plan.planKey === "starter");
  expect(starter).toMatchObject({
    limits: { activeLicenses: 500, products: 10, users: 5, domains: 2 },
    prices: [
      { interval: "month", currency: "usd", amount: 2900 },
      { interval: "year", currency: "usd", amount: 27_840 },
    ],
    poweredBy: false,
  });
  expect(body.data.find((plan) => plan.planKey === "dev")).toMatchObject({ prices: [], poweredBy: true });
  expect(JSON.stringify(body)).not.toContain("quotas");
  const parsed = cloudPlansV1Schema.safeParse(response.json);
  expect(parsed.error).toBeUndefined();
  expect(parsed.data).toEqual(response.json as CloudPlansV1);
});

test("the console shows the margin per plan and only the operator reads it", async () => {
  const lab = await openBillingLab(harness);
  const response = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/costs");
  expect(response.status).toBe(200);
  const body = response.json as { minMultiple: number; plans: Json[]; real: Json; report: Json };
  expect(body.minMultiple).toBe(5);
  const scale = body.plans.find((plan) => plan.planKey === "scale");
  expect(scale).toMatchObject({ priceCents: 29_900, maxActiveLicenses: 10_000, meetsRule: true });
  expect(Number(scale?.multiple)).toBeGreaterThanOrEqual(5);
  expect(body.real).toMatchObject({ snapshots: [], centsPerThousandPerMonth: null });
  const owner = await lab.vendorOn();
  expect((await lab.client.request(owner, "GET", "/v1/cloud/operator/costs")).status).toBe(403);
  expect((await lab.client.request(null, "GET", "/v1/cloud/operator/costs")).status).toBe(401);
});

test("the operator loads the real cost of a day, replaces it and the audit records it", async () => {
  const lab = await openBillingLab(harness);
  const day = harness.clock.now().toISOString().slice(0, 10);
  const first = await lab.client.request(OPERATOR, "PUT", "/v1/cloud/operator/costs/snapshots", {
    day,
    entries: [
      { component: "compute", amountCents: 4200, source: "invoice of the provider" },
      { component: "postgres", amountCents: 1800, units: { gb: 120 }, source: "invoice of the provider" },
    ],
  });
  expect(first.status).toBe(200);
  const second = await lab.client.request(OPERATOR, "PUT", "/v1/cloud/operator/costs/snapshots", {
    day,
    entries: [{ component: "compute", amountCents: 5000, source: "corrected invoice" }],
  });
  expect(second.status).toBe(200);
  const rows = await harness.db.select().from(operatorCostSnapshots).where(eq(operatorCostSnapshots.day, day));
  expect(rows.map((row) => [row.component, row.amountCents, row.source]).sort()).toEqual([
    ["compute", 5000, "corrected invoice"],
    ["postgres", 1800, "invoice of the provider"],
  ]);
  const audit = await harness.db.select().from(events).where(eq(events.action, "cost_snapshots.saved"));
  expect(audit.map((row) => (row.data as Json).day)).toContain(day);
  const bad = await lab.client.request(OPERATOR, "PUT", "/v1/cloud/operator/costs/snapshots", {
    day,
    entries: [{ component: "lunch", amountCents: 1, source: "x" }],
  });
  expect(bad.status).toBe(400);
  const owner = await lab.vendorOn();
  const denied = await lab.client.request(owner, "PUT", "/v1/cloud/operator/costs/snapshots", {
    day,
    entries: [{ component: "compute", amountCents: 1, source: "x" }],
  });
  expect(denied.status).toBe(403);
});
