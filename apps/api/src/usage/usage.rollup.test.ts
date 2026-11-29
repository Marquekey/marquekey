import { expect, test } from "bun:test";
import { usageMeters } from "@marquekey/db/meters";
import { planEntitlements } from "@marquekey/db/plans";
import { vendorSettings } from "@marquekey/db/settings";
import { makeActivation, makeOfflineRequest } from "@marquekey/db/testing/activations.factory";
import { makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makeUsagePeriod, makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { usagePeriods, usageRollupCursors } from "@marquekey/db/usage";
import { addMinutes } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { activationFixtures, type Licensed } from "../activations/testing/activations.fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { tickUsagePeriods } from "./usage.jobs.ts";
import { currentWindow, openUsagePeriod } from "./usage.periods.ts";
import { type MeterRow, rollupVendor } from "./usage.rollup.ts";

const harness = useHarness("usage_rollup");
const fixtures = activationFixtures(harness);

const at = (day: number, hour = 12, minute = 0) => new Date(Date.UTC(2026, 0, day, hour, minute));
const dec = (day: number, hour = 12) => new Date(Date.UTC(2025, 11, day, hour));

interface World {
  setup: Licensed;
  meter: MeterRow;
  vendorId: string;
}

async function world(settings: Record<string, unknown> = {}): Promise<World> {
  harness.clock.set(at(1, 0));
  const setup = await fixtures.licensed();
  const vendorId = setup.scope.vendorId;
  const meter = (await makeUsageMeter(setup.ctx, { key: "seats", createdAt: dec(1) })) as MeterRow;
  const entries = Object.entries(settings).map(([key, value]) => ({ vendorId, key, value }));
  if (entries.length > 0) {
    await harness.db.insert(vendorSettings).values(entries);
  }
  return { setup, meter, vendorId };
}

async function open(w: World) {
  const period = await harness.db.transaction(async (tx) => {
    const window = await currentWindow(tx, w.setup.license, harness.clock.now());
    if (!window) {
      throw new Error("no window");
    }
    return openUsagePeriod(harness.deps, tx, { license: w.setup.license, meter: w.meter, window });
  });
  if (!period) {
    throw new Error("the period was not opened");
  }
  return period;
}

async function activation(w: World, extra: Record<string, unknown> = {}) {
  return makeActivation(w.setup.ctx, { license: w.setup.license, ...extra });
}

async function report(w: World, activationId: string, reportedAt: Date, seats: number, receivedAt = reportedAt) {
  await makeUsageReport(w.setup.ctx, { activationId, reportedAt, receivedAt, usage: { seats } });
}

async function periodOf(id: string) {
  const [row] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, id));
  if (!row) {
    throw new Error(`no period ${id}`);
  }
  return row;
}

async function rollupDays(w: World, from: number, to: number) {
  for (let day = from; day <= to; day += 1) {
    harness.clock.set(at(day, 23));
    await rollupVendor(harness.deps, w.vendorId);
  }
}

const days = (values: number[], first = 1) =>
  Object.fromEntries(values.map((value, index) => [`2026-01-${String(first + index).padStart(2, "0")}`, value]));

test("one activation and several: the day is the sum of each activation's maximum, the period the highest day", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  const b = await activation(w);
  await report(w, a.id, at(1, 9), 8);
  await report(w, a.id, at(1, 18), 6);
  await report(w, b.id, at(1, 10), 9);
  await report(w, a.id, at(2, 9), 5);
  await report(w, b.id, at(2, 9), 3);
  await rollupDays(w, 1, 2);
  expect(await periodOf(period.id)).toMatchObject({
    daily: days([17, 8]),
    observedMax: 17,
    estimated: false,
    included: 25,
    overageUnits: 0,
  });
});

test("an activation that goes silent carries its last value for staleAfterDays days and then counts 0", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  await report(w, a.id, at(1, 8), 12);
  await report(w, a.id, at(1, 20), 10);
  await rollupDays(w, 1, 7);
  expect((await periodOf(period.id)).daily).toEqual(days([12, 10, 10, 10, 0, 0, 0]));
});

test("a value reported before the period starts carries into its first days", async () => {
  const w = await world();
  const a = await activation(w);
  await report(w, a.id, dec(30), 7);
  await report(w, a.id, dec(20), 40);
  const period = await open(w);
  await report(w, a.id, at(4), 2);
  await rollupDays(w, 1, 4);
  expect(await periodOf(period.id)).toMatchObject({ daily: days([7, 7, 0, 2]), observedMax: 7, estimated: false });
});

test("a deactivated activation counts until the day before it was deactivated", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w, { status: "deactivated", deactivatedAt: at(5, 12) });
  const b = await activation(w);
  for (let day = 1; day <= 5; day += 1) {
    await report(w, a.id, at(day, 8), 10);
  }
  for (let day = 1; day <= 7; day += 1) {
    await report(w, b.id, at(day, 8), 4);
  }
  await rollupDays(w, 1, 7);
  expect((await periodOf(period.id)).daily).toEqual(days([14, 14, 14, 14, 4, 4, 4]));
});

test("an instance that moves to another machine on the same day is not counted twice", async () => {
  const w = await world();
  const period = await open(w);
  const old = await activation(w, { status: "deactivated", deactivatedAt: at(3, 9) });
  const moved = await activation(w);
  await report(w, old.id, at(1, 8), 10);
  await report(w, old.id, at(2, 8), 10);
  await report(w, old.id, at(3, 8), 10);
  await report(w, moved.id, at(3, 10), 10);
  await report(w, moved.id, at(4, 10), 10);
  await rollupDays(w, 1, 4);
  expect(await periodOf(period.id)).toMatchObject({ daily: days([10, 10, 10, 10]), observedMax: 10 });
});

test("an offline deactivation counts until the day before the iat of its request, not the day it was uploaded", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w, { status: "deactivated", deactivatedAt: at(6, 12) });
  await makeOfflineRequest(w.setup.ctx, {
    kind: "deactivation",
    result: { activationId: a.id, deactivated: true, signedAt: at(3, 12).toISOString() },
  });
  await report(w, a.id, at(1, 8), 10);
  await report(w, a.id, at(2, 8), 10);
  await rollupDays(w, 1, 6);
  expect((await periodOf(period.id)).daily).toEqual(days([10, 10, 0, 0, 0, 0]));
});

test("reports out of order and late offline reports give the same days as computing everything at once", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  const offline = await activation(w);
  for (const day of [5, 2, 4, 1, 3]) {
    await report(w, a.id, at(day, 9), day * 2, at(5, 9));
  }
  await rollupDays(w, 5, 9);
  await makeUsageReport(w.setup.ctx, {
    activationId: offline.id,
    reportedAt: at(3, 6),
    receivedAt: at(10, 8),
    source: "offline",
    usage: { seats: 50 },
  });
  await makeUsageReport(w.setup.ctx, {
    activationId: offline.id,
    reportedAt: dec(20, 6),
    receivedAt: at(10, 8),
    source: "offline",
    usage: { seats: 90 },
  });
  await rollupDays(w, 10, 10);
  const incremental = await periodOf(period.id);
  expect(incremental.daily).toMatchObject(days([2, 4, 56, 58, 60, 60, 10, 10, 0, 0]));
  expect(incremental.observedMax).toBe(60);
  await harness.db.delete(usageRollupCursors).where(eq(usageRollupCursors.vendorId, w.vendorId));
  await rollupVendor(harness.deps, w.vendorId);
  expect((await periodOf(period.id)).daily).toEqual(incremental.daily);
});

test("the rollup is idempotent and takes reports that confirm up to 5 minutes before its cursor", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  await report(w, a.id, at(1, 9), 3);
  await rollupDays(w, 1, 10);
  const first = await periodOf(period.id);
  await rollupVendor(harness.deps, w.vendorId);
  expect((await periodOf(period.id)).daily).toEqual(first.daily);
  const cursor = harness.clock.now();
  await makeUsageReport(w.setup.ctx, {
    activationId: a.id,
    reportedAt: at(2, 9),
    receivedAt: addMinutes(cursor, -2),
    source: "offline",
    usage: { seats: 30 },
  });
  await makeUsageReport(w.setup.ctx, {
    activationId: a.id,
    reportedAt: at(1, 10),
    receivedAt: addMinutes(cursor, -10),
    source: "offline",
    usage: { seats: 80 },
  });
  harness.clock.set(addMinutes(cursor, 60));
  await rollupVendor(harness.deps, w.vendorId);
  const after = await periodOf(period.id);
  expect(after.daily["2026-01-02"]).toBe(30);
  expect(after.daily["2026-01-01"]).toBe(3);
  expect(after.observedMax).toBe(30);
});

test("an override is what the overage uses while the observed maximum stays visible", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  await report(w, a.id, at(1, 9), 30);
  await harness.db.update(usagePeriods).set({ overrideValue: 40 }).where(eq(usagePeriods.id, period.id));
  await rollupDays(w, 1, 1);
  expect(await periodOf(period.id)).toMatchObject({
    observedMax: 30,
    overrideValue: 40,
    included: 25,
    overageUnits: 15,
  });
});

test("included keeps the highest limit of the plan seen in the period", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  const seats = and(eq(planEntitlements.planId, w.setup.plan.id), eq(planEntitlements.key, "seats"));
  await harness.db.update(planEntitlements).set({ value: 10 }).where(seats);
  await report(w, a.id, at(1, 9), 30);
  await rollupDays(w, 1, 1);
  expect(await periodOf(period.id)).toMatchObject({ included: 25, overageUnits: 5 });
  await harness.db.update(planEntitlements).set({ value: 40 }).where(seats);
  await report(w, a.id, at(2, 9), 30);
  await rollupDays(w, 2, 2);
  expect(await periodOf(period.id)).toMatchObject({ included: 40, overageUnits: 0 });
});

test("a period without reports carries the last period that was not estimated and never chains estimates", async () => {
  const w = await world();
  const meter = w.meter;
  const license = w.setup.license;
  await makeUsagePeriod(w.setup.ctx, {
    license,
    meter,
    startsAt: new Date("2025-11-01T00:00:00Z"),
    endsAt: dec(1, 0),
    status: "exported",
    observedMax: 30,
  });
  await makeUsagePeriod(w.setup.ctx, {
    license,
    meter,
    startsAt: dec(1, 0),
    endsAt: at(1, 0),
    status: "exported",
    observedMax: 99,
    estimated: true,
  });
  await activation(w, { isOffline: true });
  const period = await open(w);
  await rollupDays(w, 1, 3);
  expect(await periodOf(period.id)).toMatchObject({ observedMax: 30, estimated: true, overageUnits: 5 });
});

test("a license with network that sends no reports is not estimated and has no overage", async () => {
  const w = await world();
  await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: dec(1, 0),
    endsAt: at(1, 0),
    status: "exported",
    observedMax: 30,
  });
  await activation(w);
  await activation(w, { isOffline: true, status: "deactivated", deactivatedAt: dec(20) });
  const period = await open(w);
  await rollupDays(w, 1, 3);
  expect(await periodOf(period.id)).toMatchObject({ observedMax: 0, estimated: false, overageUnits: 0 });
});

test("with the skip policy a period without reports is 0 and estimated", async () => {
  const w = await world({ "metering.offlinePolicy": "skip" });
  await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: dec(1, 0),
    endsAt: at(1, 0),
    status: "exported",
    observedMax: 30,
  });
  await activation(w, { isOffline: true });
  const period = await open(w);
  await rollupDays(w, 1, 3);
  expect(await periodOf(period.id)).toMatchObject({ observedMax: 0, estimated: true });
});

test("the rollup never touches a period whose grace for late reports is over", async () => {
  const w = await world({ "metering.lateReportGraceHours": 24 });
  const a = await activation(w);
  const closing = await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: dec(1, 0),
    endsAt: at(1, 0),
    status: "closing",
  });
  await report(w, a.id, dec(31, 9), 6, at(1, 9));
  await rollupDays(w, 1, 1);
  expect((await periodOf(closing.id)).observedMax).toBe(6);
  await report(w, a.id, dec(31, 10), 9, at(2, 9));
  await rollupDays(w, 2, 2);
  expect((await periodOf(closing.id)).observedMax).toBe(6);
});

test("a failed recompute keeps the cursor so the next run recalculates the late days", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  await report(w, a.id, at(1, 9), 3);
  await rollupDays(w, 1, 10);
  const cursor = harness.clock.now();
  await makeUsageReport(w.setup.ctx, {
    activationId: a.id,
    reportedAt: at(2, 9),
    receivedAt: addMinutes(cursor, 1),
    source: "offline",
    usage: { seats: 30 },
  });
  harness.clock.set(addMinutes(cursor, 60));
  const db = new Proxy(harness.deps.db, {
    get: (target, key) =>
      key === "transaction" ? () => Promise.reject(new Error("boom")) : Reflect.get(target, key, target),
  });
  await rollupVendor({ ...harness.deps, db }, w.vendorId);
  const [kept] = await harness.db.select().from(usageRollupCursors).where(eq(usageRollupCursors.vendorId, w.vendorId));
  expect(kept?.receivedThrough).toEqual(cursor);
  await rollupVendor(harness.deps, w.vendorId);
  expect((await periodOf(period.id)).daily["2026-01-02"]).toBe(30);
});

test("raising included_default applies to the periods that open later, not to the open one", async () => {
  const w = await world();
  const meter = (await makeUsageMeter(w.setup.ctx, {
    key: "nodes",
    includedDefault: 5,
    createdAt: dec(1),
  })) as MeterRow;
  const period = await open({ ...w, meter });
  await harness.db.update(usageMeters).set({ includedDefault: 20 }).where(eq(usageMeters.id, meter.id));
  const a = await activation(w);
  await makeUsageReport(w.setup.ctx, {
    activationId: a.id,
    reportedAt: at(2),
    receivedAt: at(2),
    usage: { nodes: 12 },
  });
  await rollupDays(w, 1, 3);
  expect(await periodOf(period.id)).toMatchObject({ included: 5, observedMax: 12, overageUnits: 7 });
});

test("the close keeps the value at the end of the grace even if it runs later than that", async () => {
  const w = await world({ "metering.lateReportGraceHours": 24 });
  const period = await open(w);
  const a = await activation(w);
  await report(w, a.id, at(20), 8);
  await report(w, a.id, at(31, 22), 30, new Date(Date.UTC(2026, 1, 2, 6)));
  harness.clock.set(new Date(Date.UTC(2026, 1, 2, 7)));
  await tickUsagePeriods(harness.deps);
  expect(await periodOf(period.id)).toMatchObject({ status: "exported", observedMax: 8 });
});

test("an offline activation that appears after the period does not make it estimated", async () => {
  const w = await world({ "metering.lateReportGraceHours": 48 });
  await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: dec(1, 0),
    endsAt: at(1, 0),
    status: "exported",
    observedMax: 30,
  });
  const period = await open(w);
  await activation(w, { isOffline: true, firstSeenAt: new Date(Date.UTC(2026, 1, 1, 12)) });
  harness.clock.set(new Date(Date.UTC(2026, 1, 1, 23)));
  await rollupVendor(harness.deps, w.vendorId);
  expect(await periodOf(period.id)).toMatchObject({ observedMax: 0, estimated: false, overageUnits: 0 });
});
