import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { events } from "@marquekey/db/events";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenseOverrides } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { makeActivation, makeOfflineRequest } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageAlertRule, makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makeUsagePeriod, makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { usagePeriods, usageRollupCursors } from "@marquekey/db/usage";
import { and, eq, inArray } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { type LicenseSetup, reloadLicense, withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { openDuePeriods, rollupUsagePeriods } from "./usage.jobs.ts";

const harness = useHarness("usage_rollup_equivalence");

const GOLDEN = new URL("./testing/usage.rollup.golden.json", import.meta.url);

const at = (day: number, hour = 12) => new Date(Date.UTC(2026, 0, day, hour));
const dec = (day: number, hour = 12) => new Date(Date.UTC(2025, 11, day, hour));

const labels = new Map<string, string>();
const name = (id: string, label: string) => {
  labels.set(id, label);
  return id;
};

interface Usage {
  seats?: number;
  servers?: number;
}

async function report(ctx: FixtureContext, activationId: string, reportedAt: Date, usage: Usage, receivedAt?: Date) {
  await makeUsageReport(ctx, {
    activationId,
    reportedAt,
    receivedAt: receivedAt ?? reportedAt,
    source: receivedAt === undefined ? "online" : "offline",
    usage: usage as Record<string, number>,
  });
}

async function licenseOf(setup: LicenseSetup, label: string): Promise<LicenseRow> {
  const customer = await makeCustomer(setup.ctx, { name: `Customer ${label}` });
  const row = await makeLicense(setup.ctx, { plan: setup.plan, customer });
  name(row.id, label);
  return reloadLicense(harness, row.id);
}

async function activationOf(
  ctx: FixtureContext,
  license: LicenseRow,
  label: string,
  extra: Record<string, unknown> = {},
) {
  const row = await makeActivation(ctx, { license, ...extra });
  name(row.id, label);
  return row.id;
}

function normalized(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value).replace(/\b[a-z]{2,4}_[0-9A-Za-z]{12,}\b/g, (id) => labels.get(id) ?? `unknown:${id}`),
  );
}

async function snapshot(vendorIds: string[]) {
  const periods = await harness.db.select().from(usagePeriods).where(inArray(usagePeriods.vendorId, vendorIds));
  for (const period of periods) {
    const meter = labels.get(period.meterId) ?? period.meterId;
    const license = labels.get(period.licenseId) ?? period.licenseId;
    labels.set(period.id, `${license}/${meter}/${period.startsAt.toISOString().slice(0, 10)}`);
  }
  const trail = await harness.db
    .select({ action: events.action, licenseId: events.licenseId, data: events.data })
    .from(events)
    .where(
      and(
        inArray(events.vendorId, vendorIds),
        inArray(events.action, ["usage.anomaly", "usage.threshold_reached", "usage.period_opened"]),
      ),
    );
  const notices = await harness.db
    .select({ type: notificationEvents.type, dedupeKey: notificationEvents.dedupeKey, data: notificationEvents.data })
    .from(notificationEvents)
    .where(inArray(notificationEvents.vendorId, vendorIds));
  const sorted = <T>(rows: T[]) =>
    (normalized(rows) as T[]).map((row) => JSON.stringify(row)).sort((a, b) => (a < b ? -1 : 1));
  return {
    periods: sorted(
      periods.map((period) => ({
        id: period.id,
        status: period.status,
        endsAt: period.endsAt.toISOString(),
        daily: period.daily,
        observedMax: period.observedMax,
        overageUnits: period.overageUnits,
        estimated: period.estimated,
        included: period.included,
        prepaidQuantity: period.prepaidQuantity,
        overrideValue: period.overrideValue,
        anomalies: period.anomalies,
        alertsSent: period.alertsSent,
      })),
    ),
    events: sorted(trail),
    notices: sorted(notices),
  };
}

async function rollupAt(when: Date, vendorIds: string[]) {
  harness.clock.set(when);
  const recomputed = await rollupUsagePeriods(harness.deps);
  return { at: when.toISOString(), recomputed, ...(await snapshot(vendorIds)) };
}

test("the rollup gives the same periods, anomalies and alerts as the recorded reference", async () => {
  harness.clock.set(at(1, 0));
  const main = await withLicense(harness);
  const other = await withLicense(harness);
  const { ctx } = main;
  const vendorId = main.scope.vendorId;
  name(vendorId, "vendor");
  name(other.scope.vendorId, "other-vendor");
  name(main.license.id, "L0");
  name(other.license.id, "B1");
  await harness.db.insert(vendorSettings).values([{ vendorId, key: "metering.staleAfterDays", value: 2 }]);
  await harness.db.insert(instanceSettings).values({ key: "usage.rollupBatchSize", value: 10 });
  const seats = await makeUsageMeter(ctx, {
    key: "seats",
    createdAt: dec(1),
    unitAmount: 500,
    floorFromLimit: true,
  });
  const servers = await makeUsageMeter(ctx, {
    key: "servers",
    createdAt: dec(1),
    unitAmount: 300,
    includedDefault: 10,
  });
  name(seats.id, "seats");
  name(servers.id, "servers");
  const otherSeats = await makeUsageMeter(other.ctx, { key: "seats", createdAt: dec(1), unitAmount: 100 });
  name(otherSeats.id, "other-seats");
  for (const [label, rule] of [
    ["rule-seats-80", { key: "seats", thresholdPercent: 80, notify: "vendor" as const }],
    ["rule-seats-120", { key: "seats", thresholdPercent: 120, notify: "both" as const }],
    ["rule-servers-100", { key: "servers", thresholdPercent: 100, notify: "customer" as const }],
    ["rule-servers-off", { key: "servers", thresholdPercent: 10, enabled: false }],
    ["rule-limit-seats", { target: "limit" as const, key: "seats", thresholdPercent: 80 }],
  ] as const) {
    name((await makeUsageAlertRule(ctx, rule)).id, label);
  }
  name((await makeUsageAlertRule(other.ctx, { key: "seats", thresholdPercent: 50 })).id, "other-rule");

  const l1 = await licenseOf(main, "L1");
  const l2 = await licenseOf(main, "L2");
  const l3 = await licenseOf(main, "L3");
  const l4 = await licenseOf(main, "L4");
  const l5 = await licenseOf(main, "L5");
  const l6 = await licenseOf(main, "L6");
  const l7 = await licenseOf(main, "L7");
  const l8 = await licenseOf(main, "L8");

  const a1 = await activationOf(ctx, l1, "L1-a1");
  const a2 = await activationOf(ctx, l1, "L1-a2");
  const old = await activationOf(ctx, l2, "L2-old", { status: "deactivated", deactivatedAt: at(3, 9) });
  const moved = await activationOf(ctx, l2, "L2-moved");
  const away = await activationOf(ctx, l2, "L2-away", { status: "deactivated", deactivatedAt: at(6, 12) });
  await makeOfflineRequest(ctx, {
    kind: "deactivation",
    result: { activationId: away, deactivated: true, signedAt: at(4, 12).toISOString() },
  });
  await activationOf(ctx, l3, "L3-offline", { isOffline: true });
  const silent = await activationOf(ctx, l4, "L4-silent", { lastSignatureAt: at(6, 8) });
  const steady = await activationOf(ctx, l4, "L4-steady", { lastSignatureAt: at(6, 8) });
  const big = await activationOf(ctx, l5, "L5-a");
  const late = await activationOf(ctx, l6, "L6-a");
  const addon = await activationOf(ctx, l7, "L7-a");
  const drop = await activationOf(ctx, l8, "L8-a");
  const outside = await activationOf(other.ctx, other.license, "B1-a");
  await activationOf(ctx, main.license, "L0-offline", {
    isOffline: true,
    deactivatedAt: dec(20),
    status: "deactivated",
  });

  for (const meter of [seats, servers]) {
    await makeUsagePeriod(ctx, {
      license: l3,
      meter,
      startsAt: dec(1, 0),
      endsAt: at(1, 0),
      status: "exported",
      observedMax: meter.key === "seats" ? 30 : 12,
    });
    await makeUsagePeriod(ctx, {
      license: main.license,
      meter,
      startsAt: dec(1, 0),
      endsAt: at(1, 0),
      status: "exported",
      observedMax: 20,
    });
  }
  await makeUsagePeriod(ctx, { license: l6, meter: seats, startsAt: dec(1, 0), endsAt: at(1, 0), status: "closing" });
  await makeUsagePeriod(ctx, {
    license: l6,
    meter: servers,
    startsAt: new Date("2025-11-01T00:00:00Z"),
    endsAt: dec(20, 0),
    status: "closing",
    observedMax: 4,
  });
  await harness.db.insert(licenseOverrides).values({
    vendorId,
    productId: l5.productId,
    mode: l5.mode,
    licenseId: l5.id,
    limits: { seats: 40 },
  });
  await harness.db
    .update(licenseCommercial)
    .set({ addons: { limit: { seats: 10 } } })
    .where(and(eq(licenseCommercial.vendorId, vendorId), eq(licenseCommercial.licenseId, l7.id)));
  await makeEvent(ctx, {
    action: "activation.epoch_conflict",
    licenseId: l4.id,
    at: at(2, 8),
    data: { activationId: silent, epoch: 3 },
  });

  await report(ctx, a1, at(1, 9), { seats: 10, servers: 3 });
  await report(ctx, a1, at(1, 18), { seats: 7, servers: 2 });
  await report(ctx, old, at(1, 8), { seats: 10 });
  await report(ctx, away, at(1, 8), { seats: 6, servers: 1 });
  await report(ctx, silent, at(1, 7), { seats: 5 });
  await report(ctx, steady, at(1, 7), { seats: 2, servers: 2 });
  await report(ctx, late, dec(31, 10), { seats: 7 }, at(1, 9));
  await report(ctx, late, at(1, 10), { seats: 3 });
  await report(ctx, addon, at(1, 10), { seats: 33, servers: 11 });
  await report(other.ctx, outside, at(1, 10), { seats: 4 });
  await report(ctx, drop, at(1, 10), { seats: 20, servers: 8 });

  const vendorIds = [vendorId, other.scope.vendorId];
  const runs: unknown[] = [];
  let opened = 0;
  for (;;) {
    const count = await openDuePeriods(harness.deps);
    opened += count;
    if (count === 0) {
      break;
    }
  }
  runs.push({ opened, ...(await snapshot(vendorIds)) });
  runs.push(await rollupAt(at(1, 23), vendorIds));

  await report(ctx, a1, at(2, 9), { seats: 1, servers: 3 });
  await report(ctx, a2, at(2, 10), { seats: 5, servers: 1 });
  await report(ctx, a1, at(3, 9), { seats: 8, servers: 4 });
  await report(ctx, a2, at(3, 10), { seats: 5, servers: 2 });
  await report(ctx, old, at(2, 8), { seats: 10 });
  await report(ctx, old, at(3, 8), { seats: 10 });
  await report(ctx, moved, at(3, 10), { seats: 10, servers: 2 });
  await report(ctx, away, at(2, 8), { seats: 6, servers: 1 });
  await report(ctx, steady, at(3, 7), { seats: 3, servers: 2 });
  await report(ctx, big, at(2, 9), { seats: 44, servers: 2 });
  await report(ctx, addon, at(3, 10), { seats: 36, servers: 12 });
  await report(other.ctx, outside, at(2, 10), { seats: 9 });
  await report(ctx, drop, at(2, 10), { seats: 2, servers: 8 });
  await report(ctx, drop, at(3, 10), { seats: 18, servers: 1 });
  await harness.db
    .update(usagePeriods)
    .set({ overrideValue: 15, prepaidQuantity: 5 })
    .where(
      and(eq(usagePeriods.vendorId, vendorId), eq(usagePeriods.licenseId, l5.id), eq(usagePeriods.status, "open")),
    );
  runs.push(await rollupAt(at(3, 23), vendorIds));

  await harness.db
    .update(licenseOverrides)
    .set({ limits: { seats: 50 } })
    .where(and(eq(licenseOverrides.vendorId, vendorId), eq(licenseOverrides.licenseId, l5.id)));
  await report(ctx, a2, at(2, 14), { seats: 9, servers: 6 }, at(5, 8));
  await report(ctx, away, at(4, 8), { seats: 6, servers: 1 });
  await report(ctx, moved, at(4, 10), { seats: 12, servers: 3 });
  await report(ctx, a1, at(5, 9), { seats: 9, servers: 5 });
  await report(ctx, big, at(5, 9), { seats: 30 });
  await report(other.ctx, outside, at(5, 10), { seats: 2 });
  await report(ctx, drop, at(5, 10), { servers: 9 });
  runs.push(await rollupAt(at(5, 23), vendorIds));

  await report(ctx, a1, at(6, 9), { seats: 9, servers: 5 });
  await report(ctx, steady, at(6, 7), { seats: 3, servers: 2 });
  await report(ctx, moved, at(6, 10), { seats: 12, servers: 3 });
  await report(ctx, addon, at(6, 10), { seats: 40, servers: 13 });
  runs.push(await rollupAt(at(6, 23), vendorIds));

  await harness.db.delete(usageRollupCursors).where(inArray(usageRollupCursors.vendorId, vendorIds));
  runs.push(await rollupAt(new Date(at(6, 23).getTime() + 30 * 60_000), vendorIds));

  expect(runs).toEqual(JSON.parse(readFileSync(GOLDEN, "utf8")));
});
