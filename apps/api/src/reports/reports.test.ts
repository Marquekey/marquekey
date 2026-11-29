import { expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { resellers } from "@marquekey/db/resellers";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { fixtureId, seededRandom, withReseller } from "@marquekey/db/testing/fixtures";
import { makeLicenseCommercial } from "@marquekey/db/testing/license-commercial.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeStoreCustomer } from "@marquekey/db/testing/store-users.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { makeTrial, makeTrialClaim } from "@marquekey/db/testing/trials.factory";
import { makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { countPaidLiveLicenses, paidLicenseCondition } from "./reports.paid.ts";

const harness = useHarness("reports");

const IN_PERIOD = new Date("2026-03-10T12:00:00Z");
const BEFORE_PERIOD = new Date("2026-02-10T12:00:00Z");
const NEXT_YEAR = new Date("2027-03-10T12:00:00Z");

async function seeded() {
  const setup = await withLicense(harness);
  const { ctx, plan } = setup;
  const connection = await makeStripeConnection(ctx);
  const unsellable = await makePlan(ctx, { name: "Internal", sellable: false });
  const licenseOf = async (
    overrides: Parameters<typeof makeLicense>[1] extends infer T
      ? Partial<Omit<T & object, "plan" | "customer">>
      : never,
    commercial: Parameters<typeof makeLicenseCommercial>[1] extends infer T
      ? Partial<Omit<T & object, "license">>
      : never,
    chosenPlan = plan,
  ) => {
    const customer = await makeCustomer(ctx);
    const license = await makeLicense(ctx, { plan: chosenPlan, customer, createdAt: IN_PERIOD, ...overrides });
    await makeLicenseCommercial(ctx, { license, ...commercial });
    return { license, customer };
  };

  const negotiated = await licenseOf(
    { term: "subscription", contractEndsAt: NEXT_YEAR },
    { channel: "sales", priceAmount: 120_000, interval: "P1Y" },
  );
  const store = await licenseOf(
    { term: "subscription", contractEndsAt: NEXT_YEAR, paidThroughAt: NEXT_YEAR },
    { channel: "store", priceAmount: 1_000, supportAmount: 200, interval: "P1M" },
  );
  await makeSubscription(ctx, {
    license: store.license,
    connection,
    currentPeriodEnd: new Date("2026-03-28T00:00:00Z"),
  });
  await makeOrder(ctx, {
    customer: store.customer,
    connection,
    licenseId: store.license.id,
    status: "paid",
    amount: 1_200,
    paidAt: IN_PERIOD,
  });
  const unsynced = await licenseOf(
    { term: "subscription", contractEndsAt: NEXT_YEAR },
    { channel: "store", priceAmount: 5_000, interval: "P1M" },
  );
  await makeOrder(ctx, {
    customer: unsynced.customer,
    connection,
    licenseId: unsynced.license.id,
    status: "paid",
    amount: 5_000,
    paidAt: IN_PERIOD,
  });
  const pending = await licenseOf(
    { term: "subscription", contractEndsAt: NEXT_YEAR },
    { channel: "store", priceAmount: 700, interval: "P1M" },
  );
  await makeOrder(ctx, { customer: pending.customer, connection, licenseId: pending.license.id, status: "pending" });
  const free = await licenseOf({}, { channel: "sales", priceAmount: 0 });
  const perpetual = await licenseOf({}, { channel: "sales", priceAmount: 50_000 });
  const hidden = await licenseOf(
    { term: "subscription", contractEndsAt: NEXT_YEAR },
    { channel: "sales", priceAmount: 9_000, interval: "P1M" },
    unsellable,
  );
  const revoked = await licenseOf(
    { status: "revoked", createdAt: BEFORE_PERIOD },
    { channel: "sales", priceAmount: 9_000 },
  );
  const trialLicense = await licenseOf(
    { term: "trial", contractEndsAt: NEXT_YEAR },
    { channel: "trial", priceAmount: 4_000, interval: "P1M" },
  );
  const suspended = await licenseOf(
    { status: "suspended", suspensionReason: "manual", createdAt: BEFORE_PERIOD },
    { channel: "sales", priceAmount: 100 },
  );
  return {
    setup,
    connection,
    owner: { vendorId: setup.scope.vendorId, mode: "test" as const, resellerId: null, role: "owner" as const },
    ids: { negotiated, store, unsynced, pending, free, perpetual, hidden, revoked, trialLicense, suspended },
  };
}

test("the paid license is one definition: trials, free, unsellable and revoked licenses are left out", async () => {
  const { setup, ids } = await seeded();
  const rows = await harness.db
    .select({ id: licenses.id })
    .from(licenses)
    .where(and(eq(licenses.vendorId, setup.scope.vendorId), paidLicenseCondition));
  const found = rows.map((row) => row.id).sort();
  expect(found).toEqual(
    [
      ids.negotiated.license.id,
      ids.store.license.id,
      ids.unsynced.license.id,
      ids.perpetual.license.id,
      ids.suspended.license.id,
    ].sort(),
  );
  expect(await countPaidLiveLicenses(harness.db, { vendorId: setup.scope.vendorId })).toBe(0);
});

test("the emission report counts licenses by plan and channel, the paid ones and the active activations", async () => {
  const { setup, owner, ids } = await seeded();
  await makeActivation(setup.ctx, { license: ids.negotiated.license, instanceJkt: "a".repeat(43) });
  const gone = await makeActivation(setup.ctx, { license: ids.store.license, instanceJkt: "b".repeat(43) });
  await harness.db
    .update(activations)
    .set({ status: "deactivated", deactivatedAt: IN_PERIOD })
    .where(eq(activations.id, gone.id));
  const live = await makeActivation(setup.ctx, { license: ids.store.license, instanceJkt: "c".repeat(43) });
  await makeUsageReport(setup.ctx, { activationId: live.id, reportedAt: IN_PERIOD, usage: { seats: 7 } });
  await makeUsageReport(setup.ctx, { activationId: live.id, reportedAt: IN_PERIOD, usage: { seats: 9 } });
  await makeUsageReport(setup.ctx, { activationId: live.id, reportedAt: BEFORE_PERIOD, usage: { seats: 99 } });

  const response = await harness.request(owner, "GET", "/v1/reports/emission?period=2026-03");
  expect(response.status).toBe(200);
  const report = response.json as {
    totals: Record<string, number>;
    byPlan: { channel: string; planName: string; active: number; suspended: number; created: number; paid: number }[];
    maxUsageObserved: { productId: string; limit: string; maxObserved: number }[];
  };
  expect(report.totals).toEqual({ active: 9, suspended: 1, created: 8, paid: 5, activations: 2 });
  const byChannel = (channel: string) =>
    report.byPlan.filter((row) => row.channel === channel).reduce((sum, row) => sum + row.active, 0);
  expect({ sales: byChannel("sales"), store: byChannel("store"), trial: byChannel("trial") }).toEqual({
    sales: 5,
    store: 3,
    trial: 1,
  });
  expect(report.maxUsageObserved).toEqual([{ productId: setup.scope.productId, limit: "seats", maxObserved: 9 }]);

  const onlyStore = (
    await harness.request(
      owner,
      "GET",
      `/v1/reports/emission?period=2026-03&channel=store&productId=${setup.scope.productId}`,
    )
  ).json as { totals: Record<string, number> };
  expect(onlyStore.totals).toEqual({ active: 3, suspended: 0, created: 3, paid: 2, activations: 1 });
  expect((await harness.request(owner, "GET", "/v1/reports/emission?period=2026-13")).status).toBe(400);
});

test("the revenue estimate annualizes paid recurring licenses of every channel and leaves out the rest", async () => {
  const { owner, setup } = await seeded();
  const response = await harness.request(owner, "GET", "/v1/reports/revenue");
  expect(response.status).toBe(200);
  const report = response.json as {
    estimate: boolean;
    totals: { currency: string; licenses: number; arr: number; mrr: number }[];
    rows: { channel: string; licenses: number; arr: number; mrr: number }[];
    failedPayments: number;
  };
  expect(report.estimate).toBe(true);
  expect(report.rows.map((row) => [row.channel, row.licenses, row.arr, row.mrr])).toEqual([
    ["sales", 1, 120_000, 10_000],
    ["store", 1, 14_400, 1_200],
  ]);
  expect(report.totals).toEqual([{ currency: "usd", licenses: 2, arr: 134_400, mrr: 11_200 }]);
  const store = (await harness.request(owner, "GET", "/v1/reports/revenue?channel=store")).json as typeof report;
  expect(store.totals[0]?.arr).toBe(14_400);
  expect((await harness.request(owner, "GET", `/v1/reports/revenue?productId=${setup.scope.productId}`)).status).toBe(
    200,
  );
});

test("the revenue report counts failed payments and the renewals of the month", async () => {
  const { owner, setup, connection, ids } = await seeded();
  const clock = harness.clock.now();
  await makeSubscription(setup.ctx, {
    license: ids.unsynced.license,
    connection,
    status: "past_due",
    currentPeriodEnd: clock,
  });
  await makeSubscription(setup.ctx, {
    license: ids.pending.license,
    connection,
    currentPeriodEnd: clock,
    currentPeriodStart: new Date(clock.getTime() - 86_400_000),
  });
  const report = (await harness.request(owner, "GET", "/v1/reports/revenue")).json as {
    failedPayments: number;
    renewalsThisMonth: number;
  };
  expect(report.failedPayments).toBe(1);
  expect(report.renewalsThisMonth).toBe(1);
});

test("the trials report counts the funnel by product and source with the conversion of the cohort", async () => {
  const { setup, owner, ids } = await seeded();
  const { ctx } = setup;
  const storeCustomer = await makeStoreCustomer(ctx);
  const trial = (
    license: typeof ids.trialLicense,
    overrides: Parameters<typeof makeTrial>[1] extends infer T
      ? Partial<Omit<T & object, "license" | "customer" | "storeCustomer">>
      : never,
  ) =>
    makeTrial(ctx, {
      license: license.license,
      customer: license.customer,
      storeCustomer,
      endsAt: NEXT_YEAR,
      createdAt: IN_PERIOD,
      ...overrides,
    });
  const first = await trial(ids.trialLicense, { source: "store" });
  await makeTrialClaim(ctx, { trial: first, claimedAt: IN_PERIOD });
  await makeEvent(ctx, { action: "trial.extended", licenseId: ids.trialLicense.license.id, at: IN_PERIOD });
  const second = await licenseOfTrial(ctx, setup.plan, { term: "trial", contractEndsAt: NEXT_YEAR }, "sales");
  await makeTrial(ctx, {
    license: second.license,
    customer: second.customer,
    storeCustomer,
    source: "sales",
    storeCustomerId: null,
    endsAt: NEXT_YEAR,
    createdAt: IN_PERIOD,
    convertedAt: IN_PERIOD,
  });
  const third = await licenseOfTrial(ctx, setup.plan, { term: "trial", contractEndsAt: BEFORE_PERIOD }, "sales");
  await makeTrial(ctx, {
    license: third.license,
    customer: third.customer,
    storeCustomer,
    source: "sales",
    storeCustomerId: null,
    endsAt: IN_PERIOD,
    createdAt: BEFORE_PERIOD,
    endedAt: IN_PERIOD,
  });
  const response = await harness.request(owner, "GET", "/v1/reports/trials?period=2026-03");
  expect(response.status).toBe(200);
  const report = response.json as {
    totals: Record<string, number | null>;
    rows: { source: string; started: number; claimed: number; extended: number; converted: number; expired: number }[];
  };
  expect(
    report.rows.map((row) => [row.source, row.started, row.claimed, row.extended, row.converted, row.expired]),
  ).toEqual([
    ["sales", 1, 0, 0, 1, 1],
    ["store", 1, 1, 1, 0, 0],
  ]);
  expect(report.totals).toMatchObject({ started: 2, converted: 1, expired: 1, active: 1, conversionRate: 0.5 });
  const empty = (await harness.request(owner, "GET", "/v1/reports/trials?period=2025-01")).json as typeof report;
  expect(empty.totals.conversionRate).toBeNull();
});

async function licenseOfTrial(
  ctx: Awaited<ReturnType<typeof withLicense>>["ctx"],
  plan: Awaited<ReturnType<typeof withLicense>>["plan"],
  overrides: Parameters<typeof makeLicense>[1] extends infer T ? Partial<Omit<T & object, "plan" | "customer">> : never,
  channel: "sales" | "trial",
) {
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer, createdAt: IN_PERIOD, ...overrides });
  await makeLicenseCommercial(ctx, { license, channel });
  return { license, customer };
}

test("the reports of the vendor count the licenses of a reseller with full access and leave out the aggregate ones", async () => {
  const setup = await withLicense(harness);
  const resellerId = fixtureId(seededRandom("reports-reseller"), "rsl_");
  await harness.db.insert(resellers).values({
    id: resellerId,
    vendorId: setup.scope.vendorId,
    productId: setup.scope.productId,
    mode: "test",
    slug: "reports-reseller",
    name: "Reports Reseller",
    topology: "tenant",
    status: "active",
    vendorAccess: "full",
    ceiling: { features: [], limits: {} },
    contactEmail: "reseller@example.test",
  });
  const ctx = withReseller(setup.ctx, resellerId);
  const plan = await makePlan(ctx, { name: "Reseller gold" });
  const paid = await licenseOfTrial(ctx, plan, { term: "subscription", contractEndsAt: NEXT_YEAR }, "sales");
  await harness.db
    .update(licenseCommercial)
    .set({ priceAmount: 120_000, interval: "P1Y" })
    .where(eq(licenseCommercial.licenseId, paid.license.id));
  const trial = await licenseOfTrial(ctx, plan, { term: "trial", contractEndsAt: NEXT_YEAR }, "trial");
  await makeTrial(ctx, {
    license: trial.license,
    customer: trial.customer,
    storeCustomer: await makeStoreCustomer(setup.ctx),
    source: "sales",
    storeCustomerId: null,
    endsAt: NEXT_YEAR,
    createdAt: IN_PERIOD,
  });
  const owner = { vendorId: setup.scope.vendorId, mode: "test" as const, resellerId: null, role: "owner" as const };
  const read = async () => {
    const revenue = (await harness.request(owner, "GET", "/v1/reports/revenue")).json as {
      rows: { channel: string; licenses: number; arr: number }[];
    };
    const emission = (await harness.request(owner, "GET", "/v1/reports/emission?period=2026-03")).json as {
      byPlan: { planId: string; created: number }[];
    };
    const trials = (await harness.request(owner, "GET", "/v1/reports/trials?period=2026-03")).json as {
      totals: { started: number };
    };
    return {
      arr: revenue.rows.find((row) => row.channel === "sales")?.arr ?? 0,
      emitted: emission.byPlan.filter((row) => row.planId === plan.id).reduce((sum, row) => sum + row.created, 0),
      started: trials.totals.started,
    };
  };
  expect(await read()).toEqual({ arr: 120_000, emitted: 2, started: 1 });
  await harness.db.update(resellers).set({ vendorAccess: "aggregate" }).where(eq(resellers.id, resellerId));
  expect(await read()).toEqual({ arr: 0, emitted: 0, started: 0 });
});
