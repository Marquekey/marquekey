import { expect, test } from "bun:test";
import { customers } from "@marquekey/db/customers";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { usageMeters } from "@marquekey/db/meters";
import { planEntitlements } from "@marquekey/db/plans";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makePaymentProvider } from "@marquekey/db/testing/providers.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { makeUsagePeriod, makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { usagePeriods, usageReports } from "@marquekey/db/usage";
import { addDays } from "@marquekey/platform/time";
import { and, asc, eq, sql } from "drizzle-orm";
import { activationFixtures, type Licensed } from "../activations/testing/activations.fixtures.ts";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { runConcurrently, useHarness } from "../infra/testing.ts";
import { runDueSyncs } from "../stripe-events/stripe-events.sync.ts";
import {
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";
import { openDuePeriods, rollupUsagePeriods, tickUsagePeriods } from "./usage.jobs.ts";
import { cutMonths, periodUnitPrice } from "./usage.periods.ts";
import { compactUsageReports, vendorUsageCutoff } from "./usage.retention.ts";

const harness = useHarness("usage_periods");
const fixtures = activationFixtures(harness);

async function partitionNames() {
  const rows = await harness.db.execute<{ name: string }>(
    sql`select c.relname::text as name from pg_inherits i join pg_class c on c.oid = i.inhrelid
      where i.inhparent = 'usage_reports'::regclass order by name`,
  );
  return rows.map((row) => row.name);
}

async function seedOldReport(reportedAt: Date) {
  const setup = await fixtures.licensed();
  const activation = await makeActivation(setup.ctx, { license: setup.license });
  await harness.db.execute(
    sql.raw(
      "create table if not exists usage_reports_201801 partition of usage_reports for values from ('2018-01-01') to ('2018-02-01')",
    ),
  );
  await makeUsageReport(setup.ctx, { activationId: activation.id, reportedAt });
  return { setup, id: activation.id };
}

const reportsOf = (id: string) => harness.db.select().from(usageReports).where(eq(usageReports.activationId, id));

test("compaction keeps the days of metering periods that are not billed yet", async () => {
  const { setup, id } = await seedOldReport(new Date("2018-01-10T00:00:00Z"));
  const meter = await makeUsageMeter(setup.ctx);
  const period = await makeUsagePeriod(setup.ctx, {
    license: setup.license,
    meter,
    startsAt: new Date("2018-01-05T00:00:00Z"),
    endsAt: new Date("2018-02-05T00:00:00Z"),
  });
  await compactUsageReports(harness.deps);
  expect(await partitionNames()).toContain("usage_reports_201801");
  expect(await reportsOf(id)).toHaveLength(1);
  await harness.db.update(usagePeriods).set({ status: "invoiced" }).where(eq(usagePeriods.id, period.id));
  await compactUsageReports(harness.deps);
  expect(await partitionNames()).not.toContain("usage_reports_201801");
  expect(await reportsOf(id)).toHaveLength(0);
});

test("compaction keeps reports for offline.requestMaxAgeSeconds plus metering.staleAfterDays", async () => {
  const setup = await fixtures.licensed();
  const activation = await makeActivation(setup.ctx, { license: setup.license });
  const vendorId = setup.scope.vendorId;
  await harness.db.insert(vendorSettings).values([
    { vendorId, key: "usage.retentionMonths", value: 1 },
    { vendorId, key: "metering.staleAfterDays", value: 30 },
  ]);
  const now = harness.deps.now();
  const floor = new Date(now.getTime() - (7 + 30) * 86_400_000);
  const around = (seconds: number) => new Date(floor.getTime() + seconds * 1000);
  await makeUsageReport(setup.ctx, { activationId: activation.id, reportedAt: around(3600) });
  await makeUsageReport(setup.ctx, { activationId: activation.id, reportedAt: around(-3600) });
  expect(await vendorUsageCutoff(harness.db, vendorId, now)).toEqual(floor);
  await compactUsageReports(harness.deps);
  const kept = await reportsOf(activation.id);
  expect(kept.map((report) => report.reportedAt)).toEqual([around(3600)]);
});

const at = (month: number, day: number, hour = 12) => new Date(Date.UTC(2026, month - 1, day, hour));

async function periodsOf(licenseId: string) {
  return harness.db
    .select()
    .from(usagePeriods)
    .where(eq(usagePeriods.licenseId, licenseId))
    .orderBy(asc(usagePeriods.startsAt));
}

async function meteredLicense(meter: { unitAmount?: number | null } = {}, settings: Record<string, unknown> = {}) {
  harness.clock.set(at(1, 1, 0));
  const setup: Licensed = await fixtures.licensed();
  const vendorId = setup.scope.vendorId;
  const entries = Object.entries(settings).map(([key, value]) => ({ vendorId, key, value }));
  if (entries.length > 0) {
    await harness.db.insert(vendorSettings).values(entries);
  }
  const row = await makeUsageMeter(setup.ctx, { key: "seats", createdAt: new Date("2025-12-01T00:00:00Z"), ...meter });
  return { setup, meter: row, vendorId };
}

test("the unit price of a period is round half up of unit amount, discount and months", () => {
  expect(periodUnitPrice({ unitAmount: 200, discountPercent: 0, months: 1 })).toBe(200);
  expect(periodUnitPrice({ unitAmount: 200, discountPercent: 20, months: 12 })).toBe(1920);
  expect(periodUnitPrice({ unitAmount: 1, discountPercent: 0, months: 0.5 })).toBe(1);
  expect(periodUnitPrice({ unitAmount: 200, discountPercent: 0, months: 0.3226 })).toBe(65);
  expect(periodUnitPrice({ unitAmount: null, discountPercent: 0, months: 1 })).toBeNull();
  expect(cutMonths(at(1, 1, 0), at(1, 16, 0))).toBe(0.4839);
  expect(cutMonths(at(2, 1, 0), at(2, 15, 0))).toBe(0.5);
});

test("opening is insert if missing: one open row, its past days computed and its price frozen", async () => {
  const { setup, meter } = await meteredLicense({ unitAmount: 200 });
  const activation = await makeActivation(setup.ctx, { license: setup.license });
  for (let day = 1; day <= 9; day += 1) {
    await makeUsageReport(setup.ctx, { activationId: activation.id, reportedAt: at(1, day), usage: { seats: day } });
  }
  harness.clock.set(at(1, 10));
  await runConcurrently(4, () => openDuePeriods(harness.deps));
  const [period, ...rest] = await periodsOf(setup.license.id);
  expect(rest).toEqual([]);
  expect(period).toMatchObject({
    status: "open",
    subscriptionId: null,
    startsAt: at(1, 1, 0),
    endsAt: at(2, 1, 0),
    unitAmount: 200,
    months: 1,
    discountPercent: 0,
    observedMax: 9,
  });
  expect(Object.keys(period?.daily ?? {})).toHaveLength(10);
  expect(await eventsOf(harness, setup.scope.vendorId, "usage.period_opened")).toHaveLength(1);
  await harness.db.update(usageMeters).set({ unitAmount: 500 }).where(eq(usageMeters.id, meter.id));
  harness.clock.set(at(2, 1, 0));
  await tickUsagePeriods(harness.deps);
  const [january, february] = await periodsOf(setup.license.id);
  expect(january).toMatchObject({ status: "closing", unitAmount: 200 });
  expect(february).toMatchObject({ status: "open", unitAmount: 500, startsAt: at(2, 1, 0), endsAt: at(3, 1, 0) });
});

test("included is frozen once the period ends: an upgrade at renewal does not lower the overage of the ended period", async () => {
  const { setup } = await meteredLicense();
  const activation = await makeActivation(setup.ctx, { license: setup.license });
  await openDuePeriods(harness.deps);
  await makeUsageReport(setup.ctx, {
    activationId: activation.id,
    reportedAt: at(1, 15),
    receivedAt: at(1, 15),
    usage: { seats: 30 },
  });
  harness.clock.set(at(1, 15, 20));
  await rollupUsagePeriods(harness.deps);
  harness.clock.set(at(2, 1, 1));
  await tickUsagePeriods(harness.deps);
  const seats = and(eq(planEntitlements.planId, setup.plan.id), eq(planEntitlements.key, "seats"));
  await harness.db.update(planEntitlements).set({ value: 40 }).where(seats);
  await makeUsageReport(setup.ctx, {
    activationId: activation.id,
    reportedAt: at(2, 1, 2),
    receivedAt: at(2, 1, 2),
    usage: { seats: 30 },
  });
  harness.clock.set(at(2, 1, 3));
  await rollupUsagePeriods(harness.deps);
  const [inGrace, current] = await periodsOf(setup.license.id);
  expect(inGrace).toMatchObject({ status: "closing", included: 25, overageUnits: 5 });
  expect(current).toMatchObject({ status: "open", included: 40, overageUnits: 0 });
  harness.clock.set(at(2, 3, 1));
  await tickUsagePeriods(harness.deps);
  const [january] = await periodsOf(setup.license.id);
  expect(january).toMatchObject({ status: "exported", observedMax: 30, included: 25, overageUnits: 5 });
});

test("a license without subscription runs calendar months that close as exported once the grace is over", async () => {
  const { setup, vendorId } = await meteredLicense();
  const activation = await makeActivation(setup.ctx, { license: setup.license });
  await openDuePeriods(harness.deps);
  for (let day = 1; day <= 31; day += 1) {
    harness.clock.set(at(1, day, 20));
    await makeUsageReport(setup.ctx, {
      activationId: activation.id,
      reportedAt: at(1, day),
      receivedAt: at(1, day),
      usage: { seats: 10 + (day % 7) },
    });
    await rollupUsagePeriods(harness.deps);
    await tickUsagePeriods(harness.deps);
  }
  harness.clock.set(at(2, 1, 1));
  await tickUsagePeriods(harness.deps);
  await makeUsageReport(setup.ctx, {
    activationId: activation.id,
    reportedAt: at(1, 31, 22),
    receivedAt: at(2, 2, 8),
    source: "offline",
    usage: { seats: 30 },
  });
  harness.clock.set(at(2, 2, 9));
  await rollupUsagePeriods(harness.deps);
  await tickUsagePeriods(harness.deps);
  const [inGrace] = await periodsOf(setup.license.id);
  expect(inGrace).toMatchObject({ status: "closing", observedMax: 30, overageUnits: 5, estimated: false });
  harness.clock.set(at(2, 3, 1));
  await tickUsagePeriods(harness.deps);
  const [january, february] = await periodsOf(setup.license.id);
  expect(january).toMatchObject({ status: "exported", closedAt: at(2, 3, 1), observedMax: 30, included: 25 });
  expect(Object.keys(january?.daily ?? {})).toHaveLength(31);
  expect(february).toMatchObject({ status: "open", startsAt: at(2, 1, 0) });
  const closed = await eventsOf(harness, vendorId, "usage.period_closed");
  expect(closed.map((event) => event.data)).toMatchObject([
    { periodId: january?.id, status: "exported", observedMax: 30, overageUnits: 5, estimated: false },
  ]);
  await makeUsageReport(setup.ctx, {
    activationId: activation.id,
    reportedAt: at(1, 30),
    receivedAt: at(2, 3, 2),
    source: "offline",
    usage: { seats: 90 },
  });
  harness.clock.set(at(2, 3, 3));
  await rollupUsagePeriods(harness.deps);
  expect((await periodsOf(setup.license.id))[0]).toMatchObject({ observedMax: 30 });
});

test("a priced subscription period is claimed for a separate invoice at the end of the grace, one hour after the end with grace 0", async () => {
  const { setup } = await meteredLicense({ unitAmount: 200 }, { "metering.lateReportGraceHours": 0 });
  const connection = await makeStripeConnection(setup.ctx);
  await makeSubscription(setup.ctx, {
    license: setup.license,
    connection,
    currentPeriodStart: at(1, 1, 0),
    currentPeriodEnd: at(2, 1, 0),
  });
  harness.clock.set(at(1, 5));
  await openDuePeriods(harness.deps);
  const [opened] = await periodsOf(setup.license.id);
  expect(opened).toMatchObject({ status: "open", startsAt: at(1, 1, 0), endsAt: at(2, 1, 0) });
  expect(opened?.subscriptionId).not.toBeNull();
  harness.clock.set(new Date(at(2, 1, 0).getTime() + 30 * 60_000));
  await tickUsagePeriods(harness.deps);
  expect(await periodsOf(setup.license.id)).toMatchObject([{ status: "closing", billingPath: null }]);
  harness.clock.set(at(2, 1, 1));
  await tickUsagePeriods(harness.deps);
  expect(await periodsOf(setup.license.id)).toMatchObject([{ status: "billing", billingPath: "separate_invoice" }]);
});

test("a license of a payment source never bills its usage: calendar months that close as exported", async () => {
  const { setup } = await meteredLicense({ unitAmount: 200 }, { "metering.lateReportGraceHours": 0 });
  const provider = await makePaymentProvider(setup.ctx);
  await harness.db
    .update(licenseCommercial)
    .set({ channel: "provider", providerId: provider.id })
    .where(eq(licenseCommercial.licenseId, setup.license.id));
  const connection = await makeStripeConnection(setup.ctx);
  await makeSubscription(setup.ctx, {
    license: setup.license,
    connection,
    currentPeriodStart: at(1, 1, 0),
    currentPeriodEnd: at(1, 20, 0),
  });
  harness.clock.set(at(1, 5));
  await openDuePeriods(harness.deps);
  const [opened] = await periodsOf(setup.license.id);
  expect(opened).toMatchObject({ status: "open", subscriptionId: null, startsAt: at(1, 1, 0), endsAt: at(2, 1, 0) });
  harness.clock.set(at(2, 1, 2));
  await tickUsagePeriods(harness.deps);
  const [january] = await periodsOf(setup.license.id);
  expect(january).toMatchObject({ status: "exported", billingPath: null, closedAt: at(2, 1, 2) });
});

test("sync.run cuts the open period when the subscription moves to another cycle, with fractional months", async () => {
  const stripe = new FakeStripe();
  harness.deps.stripe = stripe;
  harness.clock.set(at(1, 1, 0));
  const random = seededRandom("usage-periods:cut");
  const s = await openShop(harness, random);
  await makeUsageMeter(s.ctx, { key: "seats", unitAmount: 200, createdAt: new Date("2025-12-01T00:00:00Z") });
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "P1M", instances: 1 });
  const w = new StripeWorld(stripe, "cut");
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  const delivered = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(delivered.status).toBe(200);
  await runDueSyncs(harness.deps);
  await openDuePeriods(harness.deps);
  const licenseId = (await orderRow(harness, order.id)).licenseId as string;
  const [first] = await periodsOf(licenseId);
  expect(first).toMatchObject({ status: "open", startsAt: at(1, 1, 0), months: 1, discountPercent: 0 });
  const cutAt = at(1, 11, 0);
  harness.clock.set(cutAt);
  const subscription = stripe.subscriptions.get(paid.subscriptionId);
  for (const item of subscription?.items.data ?? []) {
    item.current_period_start = cutAt.getTime() / 1000;
    item.current_period_end = addDays(cutAt, 365).getTime() / 1000;
  }
  await harness.db.update(licenseCommercial).set({ interval: "P1Y" }).where(eq(licenseCommercial.licenseId, licenseId));
  await harness.db
    .update(subscriptions)
    .set({ syncRequestedAt: cutAt })
    .where(eq(subscriptions.stripeSubscriptionId, paid.subscriptionId));
  await runDueSyncs(harness.deps);
  const [cut, annual, ...rest] = await periodsOf(licenseId);
  expect(rest).toEqual([]);
  expect(cut).toMatchObject({
    status: "closing",
    startsAt: at(1, 1, 0),
    endsAt: cutAt,
    months: 0.3226,
    discountPercent: 0,
  });
  expect(annual).toMatchObject({
    status: "open",
    startsAt: cutAt,
    endsAt: addDays(cutAt, 365),
    months: 12,
    discountPercent: 20,
  });
  expect(cut && periodUnitPrice(cut)).toBe(65);
  expect(annual && periodUnitPrice(annual)).toBe(1920);
});

test("opening periods walks every license in batches of usage.openBatchSize", async () => {
  const { setup } = await meteredLicense();
  await harness.db.insert(instanceSettings).values({ key: "usage.openBatchSize", value: 50 });
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, setup.license.customerId));
  if (!customer) {
    throw new Error("no customer");
  }
  for (let n = 0; n < 54; n += 1) {
    await makeLicense(setup.ctx, { plan: setup.plan, customer });
  }
  harness.clock.set(at(1, 10));
  expect(await openDuePeriods(harness.deps)).toBe(55);
  expect(await openDuePeriods(harness.deps)).toBe(0);
});
