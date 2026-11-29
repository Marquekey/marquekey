import { expect, test } from "bun:test";
import { resellers } from "@marquekey/db/resellers";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageMeter, type UsageMeterRow } from "@marquekey/db/testing/meters.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeUsagePeriod } from "@marquekey/db/testing/usage.factory";
import { eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("usage-resellers");
const harness = useHarness("usage_resellers");

interface Seeded {
  licenseId: string;
  customerId: string;
  customerName: string;
  periodId: string;
}

async function seedLicense(ctx: FixtureContext, meter: UsageMeterRow, name: string): Promise<Seeded> {
  const plan = await makePlan(ctx, { name: `${name} plan` });
  const customer = await makeCustomer(ctx, { name });
  const license = await makeLicense(ctx, { plan, customer });
  const period = await makeUsagePeriod(ctx, {
    license,
    meter,
    startsAt: new Date("2026-01-01T00:00:00Z"),
    endsAt: new Date("2026-02-01T00:00:00Z"),
    status: "open",
    observedMax: 30,
    included: 10,
    overageUnits: 20,
    anomalies: [{ kind: "below_floor", at: "2026-01-02T00:00:00.000Z", detail: {} }],
  });
  return { licenseId: license.id, customerId: customer.id, customerName: name, periodId: period.id };
}

async function seedVendor(label: string) {
  const vendorId = fixtureId(random, "ven_");
  const owner: TestPrincipal = { vendorId, mode: "live", resellerId: null };
  expect((await harness.request(owner, "GET", "/v1/usage/alert-rules")).status).toBe(200);
  const base = createFixtureContext(harness.sql, {
    seed: `usage-resellers-${label}`,
    tenant: { vendorId, productId: fixtureId(random, "prd_"), mode: "live", resellerId: null },
  });
  const ctx = await seedSharedProduct(base);
  const meter = await makeUsageMeter(ctx, { key: "seats" });
  const own = await seedLicense(ctx, meter, `${label} own customer`);
  const viaReseller = async (access: "aggregate" | "full") => {
    const resellerId = fixtureId(random, "rsl_");
    const scope = { ...ctx, tenant: { ...ctx.tenant, resellerId } };
    await makeReseller(scope, { vendorAccess: access });
    return { resellerId, ...(await seedLicense(scope, meter, `${label} ${access} reseller customer`)) };
  };
  const aggregate = await viaReseller("aggregate");
  const full = await viaReseller("full");
  return { owner, own, aggregate, full };
}

async function readAll(owner: TestPrincipal, seeded: Seeded) {
  const paths = [
    "/v1/usage/export?format=jsonl",
    "/v1/usage/export?format=csv",
    "/v1/usage/report",
    "/v1/usage/periods",
    `/v1/usage/periods?licenseId=${seeded.licenseId}`,
  ];
  const listed = await Promise.all(paths.map((path) => harness.request(owner, "GET", path)));
  for (const response of listed) {
    expect(response.status).toBe(200);
  }
  const single = await Promise.all(
    [
      `/v1/usage/licenses/${seeded.licenseId}`,
      `/v1/usage/periods/${seeded.periodId}/breakdown`,
      `/v1/usage/periods/${seeded.periodId}/preview`,
    ].map((path) => harness.request(owner, "GET", path)),
  );
  return { listed: listed.map((response) => response.text), single: single.map((response) => response.status) };
}

const mentions = (texts: string[], seeded: Seeded) =>
  texts.map(
    (text) =>
      text.includes(seeded.licenseId) ||
      text.includes(seeded.customerId) ||
      text.includes(seeded.customerName) ||
      text.includes(seeded.periodId),
  );

test("every usage read of the vendor leaves out a reseller with aggregate access and shows one with full access", async () => {
  harness.clock.set(new Date("2026-01-15T00:00:00Z"));
  const a = await seedVendor("Alpha");
  const b = await seedVendor("Bravo");

  const own = await readAll(a.owner, a.own);
  expect(mentions(own.listed, a.own)).toEqual([true, true, true, true, true]);
  expect(own.single).toEqual([200, 200, 200]);

  const hidden = await readAll(a.owner, a.aggregate);
  expect(mentions(hidden.listed, a.aggregate)).toEqual([false, false, false, false, false]);
  expect(hidden.single).toEqual([404, 404, 404]);

  const shown = await readAll(a.owner, a.full);
  expect(mentions(shown.listed, a.full)).toEqual([true, true, true, true, true]);
  expect(shown.single).toEqual([200, 200, 200]);

  for (const other of [b.own, b.aggregate, b.full]) {
    const foreign = await readAll(a.owner, other);
    expect(mentions(foreign.listed, other)).toEqual([false, false, false, false, false]);
    expect(foreign.single).toEqual([404, 404, 404]);
  }

  await harness.db.update(resellers).set({ vendorAccess: "aggregate" }).where(eq(resellers.id, a.full.resellerId));
  const withdrawn = await readAll(a.owner, a.full);
  expect(mentions(withdrawn.listed, a.full)).toEqual([false, false, false, false, false]);
  expect(withdrawn.single).toEqual([404, 404, 404]);
});
