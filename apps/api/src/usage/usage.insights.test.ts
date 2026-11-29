import { expect, test } from "bun:test";
import { customers } from "@marquekey/db/customers";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageAlertRule, makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makeUsagePeriod, makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { usagePeriods } from "@marquekey/db/usage";
import { and, eq, like } from "drizzle-orm";
import { activationFixtures, type Licensed } from "../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { reloadLicense } from "../licenses/testing/licenses.fixtures.ts";
import { dropThenRise } from "./usage.anomalies.ts";
import { csvLine, type ExportRow } from "./usage.export.ts";
import { currentWindow, openUsagePeriod } from "./usage.periods.ts";
import { type MeterRow, rollupVendor } from "./usage.rollup.ts";

const harness = useHarness("usage_insights");
const fixtures = activationFixtures(harness);

const at = (day: number, hour = 12, month = 0) => new Date(Date.UTC(2026, month, day, hour));

interface World {
  setup: Licensed;
  meter: MeterRow;
  vendorId: string;
  owner: TestPrincipal;
}

async function world(meter: Partial<MeterRow> = {}, settings: Record<string, unknown> = {}): Promise<World> {
  harness.clock.set(at(1, 0));
  const setup = await fixtures.licensed();
  const vendorId = setup.scope.vendorId;
  const created = (await makeUsageMeter(setup.ctx, { key: "seats", createdAt: at(1, 0), ...meter })) as MeterRow;
  const entries = Object.entries(settings).map(([key, value]) => ({ vendorId, key, value }));
  if (entries.length > 0) {
    await harness.db.insert(vendorSettings).values(entries);
  }
  return { setup, meter: created, vendorId, owner: { vendorId, mode: "test", resellerId: null, role: "owner" } };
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

const activation = (w: World, extra: Record<string, unknown> = {}) =>
  makeActivation(w.setup.ctx, { license: w.setup.license, ...extra });

async function report(w: World, activationId: string, reportedAt: Date, seats: number) {
  await makeUsageReport(w.setup.ctx, { activationId, reportedAt, receivedAt: reportedAt, usage: { seats } });
}

async function rollup(w: World, day: number, month = 0) {
  harness.clock.set(at(day, 23, month));
  await rollupVendor(harness.deps, w.vendorId);
}

async function periodOf(id: string) {
  const [row] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, id));
  if (!row) {
    throw new Error(`no period ${id}`);
  }
  return row;
}

const eventsOf = (w: World, action: string) =>
  harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, w.vendorId), eq(events.action, action)));

const noticesOf = (w: World) =>
  harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, w.vendorId), eq(notificationEvents.type, "usage.threshold_reached")));

const kindsOf = async (id: string) => (await periodOf(id)).anomalies.map((anomaly) => anomaly.kind);

test("the drop is a fall above the percentage that is followed by a rise in the same period", () => {
  expect(dropThenRise({ "2026-01-01": 10, "2026-01-02": 1, "2026-01-03": 8 }, 80)).toHaveLength(1);
  expect(dropThenRise({ "2026-01-01": 10, "2026-01-02": 1, "2026-01-03": 1 }, 80)).toHaveLength(0);
  expect(dropThenRise({ "2026-01-01": 10, "2026-01-02": 5, "2026-01-03": 9 }, 80)).toHaveLength(0);
  expect(dropThenRise({ "2026-01-01": 10, "2026-01-02": 5, "2026-01-03": 9 }, 40)).toHaveLength(1);
});

test("a drop followed by a rise is reported once as usage.anomaly and changes nothing about the license", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  await report(w, a.id, at(1, 9), 10);
  await report(w, a.id, at(2, 9), 1);
  await report(w, a.id, at(3, 9), 8);
  for (const day of [1, 2, 3, 3]) {
    await rollup(w, day);
  }
  expect(await kindsOf(period.id)).toEqual(["drop_then_rise"]);
  const emitted = await eventsOf(w, "usage.anomaly");
  expect(emitted).toHaveLength(1);
  expect(emitted[0]?.data).toMatchObject({ periodId: period.id, kind: "drop_then_rise", day: "2026-01-02" });
  expect((await reloadLicense(harness, w.setup.license.id)).status).toBe(w.setup.license.status);
  expect((await periodOf(period.id)).status).toBe("open");
});

test("an activation that refreshes its document but stops sending the counter is reported after staleAfterDays", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w, { lastSignatureAt: at(6, 8) });
  const silent = await activation(w, { lastSignatureAt: at(1, 8) });
  await report(w, a.id, at(1, 9), 5);
  await report(w, silent.id, at(1, 9), 5);
  await rollup(w, 6);
  expect(await kindsOf(period.id)).toEqual(["counter_stale"]);
  expect((await periodOf(period.id)).anomalies[0]?.detail).toMatchObject({ activationId: a.id });
  await rollup(w, 6);
  expect(await eventsOf(w, "usage.anomaly")).toHaveLength(1);
});

test("a counter below the limit the product applies as a floor is reported only when the meter declares it", async () => {
  const plain = await world();
  const plainPeriod = await open(plain);
  await report(plain, (await activation(plain)).id, at(1, 9), 4);
  await rollup(plain, 1);
  expect(await kindsOf(plainPeriod.id)).toEqual([]);
  const floor = await world({ floorFromLimit: true });
  const period = await open(floor);
  await report(floor, (await activation(floor)).id, at(1, 9), 4);
  await rollup(floor, 1);
  expect(await kindsOf(period.id)).toEqual(["below_floor"]);
});

test("an epoch conflict of one of the activations of the license inside the period is reported", async () => {
  const w = await world();
  const period = await open(w);
  await makeEvent(w.setup.ctx, {
    action: "activation.epoch_conflict",
    licenseId: w.setup.license.id,
    at: at(2, 8),
    data: { activationId: "act_x", epoch: 3 },
  });
  await rollup(w, 2);
  expect(await kindsOf(period.id)).toEqual(["epoch_conflict"]);
});

test("a meter rule alerts once per rule and period when the usage reaches its percentage of included plus prepaid", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  const rule = await makeUsageAlertRule(w.setup.ctx, { key: "seats", thresholdPercent: 80, notify: "vendor" });
  await report(w, a.id, at(1, 9), 19);
  await rollup(w, 1);
  expect(await eventsOf(w, "usage.threshold_reached")).toHaveLength(0);
  await report(w, a.id, at(2, 9), 20);
  await rollup(w, 2);
  await rollup(w, 2);
  expect((await periodOf(period.id)).alertsSent).toEqual([rule.id]);
  const emitted = await eventsOf(w, "usage.threshold_reached");
  expect(emitted).toHaveLength(1);
  expect(emitted[0]?.data).toMatchObject({ ruleId: rule.id, target: "meter", percent: 80, used: 20, allowed: 25 });
  expect(await noticesOf(w)).toHaveLength(1);
  const second = await makeUsageAlertRule(w.setup.ctx, { key: "seats", thresholdPercent: 100, notify: "customer" });
  await report(w, a.id, at(3, 9), 25);
  await rollup(w, 3);
  expect((await periodOf(period.id)).alertsSent).toEqual([rule.id, second.id]);
  expect(await eventsOf(w, "usage.threshold_reached")).toHaveLength(2);
  expect(await noticesOf(w)).toHaveLength(1);
});

test("a disabled rule and a rule of another meter do not alert, and an override counts as the usage", async () => {
  const w = await world();
  const period = await open(w);
  const a = await activation(w);
  await makeUsageAlertRule(w.setup.ctx, { key: "seats", thresholdPercent: 50, enabled: false });
  await makeUsageAlertRule(w.setup.ctx, { key: "other", thresholdPercent: 10 });
  await report(w, a.id, at(1, 9), 20);
  await rollup(w, 1);
  expect(await eventsOf(w, "usage.threshold_reached")).toHaveLength(0);
  const overridden = await makeUsageAlertRule(w.setup.ctx, { key: "seats", thresholdPercent: 120 });
  await harness.db.update(usagePeriods).set({ overrideValue: 31 }).where(eq(usagePeriods.id, period.id));
  await rollup(w, 1);
  expect((await periodOf(period.id)).alertsSent).toEqual([overridden.id]);
});

test("a limit rule alerts once per license and UTC month", async () => {
  const w = await world();
  const a = await activation(w);
  const rule = await makeUsageAlertRule(w.setup.ctx, { target: "limit", key: "seats", thresholdPercent: 80 });
  await report(w, a.id, at(1, 9), 22);
  await rollup(w, 1);
  await rollup(w, 2);
  expect(await eventsOf(w, "usage.threshold_reached")).toHaveLength(1);
  await report(w, a.id, at(3, 9), 23);
  await rollup(w, 3);
  expect(await eventsOf(w, "usage.threshold_reached")).toHaveLength(1);
  await report(w, a.id, at(2, 9, 1), 24);
  await rollup(w, 2, 1);
  const emitted = await eventsOf(w, "usage.threshold_reached");
  expect(emitted).toHaveLength(2);
  expect(emitted[0]?.data).toMatchObject({ ruleId: rule.id, target: "limit", periodId: null, used: 22, allowed: 25 });
});

test("a limit rule walks every license in batches of usage.alertsBatchSize", async () => {
  const w = await world();
  await harness.db.insert(instanceSettings).values({ key: "usage.alertsBatchSize", value: 10 });
  try {
    await makeUsageAlertRule(w.setup.ctx, { target: "limit", key: "seats", thresholdPercent: 80 });
    const [customer] = await harness.db.select().from(customers).where(eq(customers.id, w.setup.license.customerId));
    if (!customer) {
      throw new Error("no customer");
    }
    const others = [];
    for (let n = 0; n < 11; n += 1) {
      others.push(await makeLicense(w.setup.ctx, { plan: w.setup.plan, customer }));
    }
    for (const license of [w.setup.license, ...others]) {
      const made = await makeActivation(w.setup.ctx, { license });
      await report(w, made.id, at(1, 9), 22);
    }
    await rollup(w, 1);
    const emitted = await eventsOf(w, "usage.threshold_reached");
    expect(new Set(emitted.map((row) => row.licenseId)).size).toBe(12);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "usage.alertsBatchSize"));
  }
});

test("the rules are managed through the API with their validations", async () => {
  const w = await world();
  const created = await harness.request(w.owner, "POST", "/v1/usage/alert-rules", {
    productId: w.setup.scope.productId,
    target: "meter",
    key: "seats",
    thresholdPercent: 80,
  });
  expect(created.status).toBe(201);
  const rule = created.json as { id: string; notify: string; enabled: boolean };
  expect(rule).toMatchObject({ notify: "vendor", enabled: true });
  const unknown = await harness.request(w.owner, "POST", "/v1/usage/alert-rules", {
    productId: w.setup.scope.productId,
    target: "meter",
    key: "nothing",
    thresholdPercent: 80,
  });
  expect(unknown.status).toBe(400);
  const tooHigh = await harness.request(w.owner, "POST", "/v1/usage/alert-rules", {
    productId: w.setup.scope.productId,
    target: "limit",
    key: "seats",
    thresholdPercent: 201,
  });
  expect(tooHigh.status).toBe(400);
  const patched = await harness.request(w.owner, "PATCH", `/v1/usage/alert-rules/${rule.id}`, {
    thresholdPercent: 90,
    enabled: false,
  });
  expect(patched.json).toMatchObject({ thresholdPercent: 90, enabled: false });
  const listed = await harness.request(w.owner, "GET", "/v1/usage/alert-rules");
  expect((listed.json as { data: unknown[] }).data).toHaveLength(1);
  expect((await harness.request(w.owner, "DELETE", `/v1/usage/alert-rules/${rule.id}`)).status).toBe(200);
  expect((await harness.request(w.owner, "DELETE", `/v1/usage/alert-rules/${rule.id}`)).status).toBe(404);
  const trail = await harness.db
    .select({ action: events.action, data: events.data })
    .from(events)
    .where(and(eq(events.vendorId, w.vendorId), like(events.action, "usage_alert_rule.%")))
    .orderBy(events.at, events.id);
  expect(trail.map((row) => row.action).sort()).toEqual([
    "usage_alert_rule.created",
    "usage_alert_rule.deleted",
    "usage_alert_rule.updated",
  ]);
  expect(trail.find((row) => row.action === "usage_alert_rule.updated")?.data).toMatchObject({
    ruleId: rule.id,
    changed: ["thresholdPercent", "enabled"],
  });
});

async function seedPeriods(w: World) {
  const exported = await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: at(1, 0),
    endsAt: at(1, 0, 1),
    status: "exported",
    estimated: false,
    observedMax: 30,
    included: 25,
    overageUnits: 5,
    unitAmount: 500,
    anomalies: [{ kind: "below_floor", at: at(2).toISOString(), detail: { ref: "floor" } }],
  });
  const estimated = await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: at(1, 0, 1),
    endsAt: at(1, 0, 2),
    status: "exported",
    estimated: true,
    observedMax: 30,
    included: 25,
    overageUnits: 0,
  });
  return { exported, estimated };
}

test("the export has a row per period, with exported and estimated periods, the charge and CSV or JSON Lines", async () => {
  const w = await world();
  const { exported, estimated } = await seedPeriods(w);
  const csv = await harness.request(w.owner, "GET", "/v1/usage/export");
  expect(csv.status).toBe(200);
  expect(csv.headers.get("content-type")).toContain("text/csv");
  const lines = csv.text.trimEnd().split("\r\n");
  expect(lines[0]).toStartWith("licenseId,customerId,productId,meterId,meterKey,periodId");
  expect(lines).toHaveLength(3);
  expect(lines.join("\n")).toContain(exported.id);
  expect(lines.join("\n")).toContain(estimated.id);
  const jsonl = await harness.request(w.owner, "GET", "/v1/usage/export?format=jsonl");
  const rows = jsonl.text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as ExportRow);
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.periodId === exported.id)).toMatchObject({
    periodId: exported.id,
    status: "exported",
    estimated: false,
    overageUnits: 5,
    unitAmount: 500,
    charge: 2500,
    currency: "usd",
    meterKey: "seats",
  });
  expect(rows.find((row) => row.periodId === estimated.id)).toMatchObject({ estimated: true, charge: null });
  const window = await harness.request(
    w.owner,
    "GET",
    `/v1/usage/export?format=jsonl&from=${at(15, 0).toISOString()}&to=${at(20, 0).toISOString()}`,
  );
  expect(window.text.trim().split("\n")).toHaveLength(1);
  expect(window.text).toContain(exported.id);
});

test("a text that starts like a formula is neutralized and commas and quotes are escaped in the CSV", () => {
  const row = { meterKey: '=1+1,"x"', licenseId: "lic_1", estimated: false, charge: null } as unknown as ExportRow;
  const line = csvLine(row);
  expect(line).toContain(`"'=1+1,""x"""`);
  expect(line.endsWith("\r\n")).toBe(true);
});

test("the report adds the excess by month, the licenses with the most excess and the open anomalies", async () => {
  const w = await world();
  await seedPeriods(w);
  const open = await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: at(1, 0, 2),
    endsAt: at(1, 0, 3),
    status: "open",
    overageUnits: 2,
    unitAmount: 500,
    anomalies: [{ kind: "counter_stale", at: at(5, 0, 2).toISOString(), detail: { ref: "act_1" } }],
  });
  harness.clock.set(at(10, 0, 2));
  const response = await harness.request(w.owner, "GET", "/v1/usage/report?months=3");
  expect(response.status).toBe(200);
  const body = response.json as {
    months: { month: string; overageUnits: number; charge: number; invoicedCharge: number }[];
    topLicenses: { licenseId: string; overageUnits: number; charge: number; customerName: string | null }[];
    anomalies: { periodId: string; kind: string }[];
  };
  expect(body.months.map((item) => [item.month, item.overageUnits, item.charge])).toEqual([
    ["2026-01", 5, 2500],
    ["2026-03", 2, 1000],
  ]);
  expect(body.topLicenses).toHaveLength(1);
  expect(body.topLicenses[0]).toMatchObject({ licenseId: w.setup.license.id, overageUnits: 7, charge: 3500 });
  expect(body.anomalies).toEqual([expect.objectContaining({ periodId: open.id, kind: "counter_stale" })]);
});

test("the report sums in the database with the same queries whatever the number of periods and matches the export", async () => {
  const w = await world();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "usage.exportBatchSize", value: 100 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 100 } });
  let selects = 0;
  const db = new Proxy(harness.apiDeps.db, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "select") {
        return (...args: unknown[]) => {
          selects += 1;
          return (value as (...input: unknown[]) => unknown).apply(target, args);
        };
      }
      return typeof value === "function" && property !== "$client" ? value.bind(target) : value;
    },
  });
  const counted = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, { ...harness.apiDeps, db });
  const seed = async (from: number, to: number) => {
    for (let n = from; n < to; n += 1) {
      const meter = await makeUsageMeter(w.setup.ctx, { key: `m${n}`, createdAt: at(1, 0) });
      await makeUsagePeriod(w.setup.ctx, {
        license: w.setup.license,
        meter,
        startsAt: at(1, 0, n % 2),
        endsAt: at(1, 0, (n % 2) + 1),
        status: n % 3 === 0 ? "invoiced" : "exported",
        overageUnits: 1 + (n % 4),
        unitAmount: 300 + n,
        discountPercent: n % 2 === 0 ? 12.5 : 0,
        months: n % 5 === 0 ? 0.3333 : 1,
      });
    }
  };
  const read = async () => {
    selects = 0;
    const response = await counted.request(w.owner, "GET", "/v1/usage/report?months=3");
    expect(response.status).toBe(200);
    const body = response.json as {
      months: { month: string; overageUnits: number; charge: number; invoicedCharge: number }[];
      topLicenses: { charge: number }[];
    };
    return { selects, body };
  };
  harness.clock.set(at(10, 0, 2));
  await seed(0, 2);
  const few = await read();
  await seed(2, 230);
  const many = await read();
  expect(many.selects).toBe(few.selects);
  const exported = (await harness.request(w.owner, "GET", "/v1/usage/export?format=jsonl")).text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as ExportRow);
  const expected = new Map<string, { overageUnits: number; charge: number; invoicedCharge: number }>();
  for (const row of exported) {
    const month = String(row.startsAt).slice(0, 7);
    const total = expected.get(month) ?? { overageUnits: 0, charge: 0, invoicedCharge: 0 };
    total.overageUnits += Number(row.overageUnits);
    total.charge += Number(row.charge ?? 0);
    total.invoicedCharge += row.status === "invoiced" ? Number(row.charge ?? 0) : 0;
    expected.set(month, total);
  }
  expect(
    many.body.months.map(({ month, overageUnits, charge, invoicedCharge }) => [
      month,
      { overageUnits, charge, invoicedCharge },
    ]),
  ).toEqual([...expected.entries()].sort(([a], [b]) => a.localeCompare(b)));
  const charges = exported.map((row) => Number(row.charge ?? 0)).sort((a, b) => b - a);
  expect(many.body.topLicenses.map((row) => row.charge)).toEqual(charges.slice(0, 10));
});

test("the breakdown gives the daily peak of each reporting instance, the top ones only, and counts the late reports", async () => {
  const w = await world({}, { "usage.chartActivations": 2 });
  const [first, second, third] = [await activation(w), await activation(w), await activation(w)];
  const period = await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: at(1, 0),
    endsAt: at(1, 0, 1),
    status: "exported",
    closedAt: at(5, 0, 1),
  });
  await report(w, first.id, at(3), 4);
  await report(w, first.id, at(3, 15), 6);
  await report(w, first.id, at(4), 2);
  await report(w, second.id, at(3), 9);
  await report(w, third.id, at(3), 1);
  await makeUsageReport(w.setup.ctx, {
    activationId: second.id,
    reportedAt: at(10),
    receivedAt: at(8, 0, 1),
    usage: { seats: 30 },
  });
  harness.clock.set(at(10, 0, 1));
  const response = await harness.request(w.owner, "GET", `/v1/usage/periods/${period.id}/breakdown`);
  expect(response.status).toBe(200);
  expect(response.json).toMatchObject({
    periodId: period.id,
    meterKey: "seats",
    totalActivations: 3,
    lateReports: 1,
    activations: [
      { activationId: second.id, peak: 30, daily: { "2026-01-03": 9, "2026-01-10": 30 } },
      { activationId: first.id, peak: 6, daily: { "2026-01-03": 6, "2026-01-04": 2 } },
    ],
  });
  const other = await harness.request(
    { vendorId: "ven_other0000000000000000000", mode: "test", resellerId: null, role: "owner" },
    "GET",
    `/v1/usage/periods/${period.id}/breakdown`,
  );
  expect(other.status).toBe(404);
});

test("a late report is one received after the end of the grace, also for a period held in closing, and the list shows it", async () => {
  const w = await world({}, { "metering.lateReportGraceHours": 48 });
  const instance = await activation(w);
  const period = await makeUsagePeriod(w.setup.ctx, {
    license: w.setup.license,
    meter: w.meter,
    startsAt: at(1, 0),
    endsAt: at(1, 0, 1),
    status: "closing",
  });
  const late = (reportedAt: Date, receivedAt: Date) =>
    makeUsageReport(w.setup.ctx, { activationId: instance.id, reportedAt, receivedAt, usage: { seats: 3 } });
  await late(at(20), at(2, 12, 1));
  await late(at(21), at(3, 6, 1));
  harness.clock.set(at(10, 0, 1));
  const held = await harness.request(w.owner, "GET", `/v1/usage/periods/${period.id}/breakdown`);
  expect(held.json).toMatchObject({ lateReports: 1 });
  const listed = await harness.request(w.owner, "GET", `/v1/usage/periods?license=${w.setup.license.id}`);
  expect(listed.json).toMatchObject({ data: [{ id: period.id, lateReports: 1 }] });
  await harness.db
    .update(usagePeriods)
    .set({ status: "invoiced", closedAt: at(5, 0, 1) })
    .where(eq(usagePeriods.id, period.id));
  const closed = await harness.request(w.owner, "GET", `/v1/usage/periods/${period.id}/breakdown`);
  expect(closed.json).toMatchObject({ lateReports: 1 });
});

test("the report says its window and the most months allowed, and without months it fits the window to that limit", async () => {
  const w = await world();
  const full = await harness.request(w.owner, "GET", "/v1/usage/report");
  expect(full.json).toMatchObject({ window: 6, maxMonths: 24 });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "usage.reportMaxMonths", value: 4 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 4 } });
  try {
    const fitted = await harness.request(w.owner, "GET", "/v1/usage/report");
    expect(fitted.status).toBe(200);
    expect(fitted.json).toMatchObject({ window: 4, maxMonths: 4 });
    expect((await harness.request(w.owner, "GET", "/v1/usage/report?months=6")).status).toBe(400);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "usage.reportMaxMonths"));
  }
});
