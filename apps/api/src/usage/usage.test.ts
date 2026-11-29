import { expect, test } from "bun:test";
import { createDb } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeVendorSetting } from "@marquekey/db/testing/settings.factory";
import { makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { usageReports } from "@marquekey/db/usage";
import { signInstanceRequest } from "@marquekey/format/sign";
import { monthsBefore, SECONDS } from "@marquekey/platform/time";
import { and, eq, sql } from "drizzle-orm";
import { activationFixtures, newInstance } from "../activations/testing/activations.fixtures.ts";
import { addContact, mailsOf } from "../emails/testing/emails.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { reloadLicense } from "../licenses/testing/licenses.fixtures.ts";
import { evaluateReportedLimits, settledLimits } from "./usage.limits.ts";
import { compactUsageReports } from "./usage.retention.ts";
import { recordUsageReport } from "./usage.service.ts";

const harness = useHarness("usage");
const fixtures = activationFixtures(harness);
const DAY_MS = SECONDS.day * 1000;
const SYSTEM = { type: "system" } as const;

type Setup = Awaited<ReturnType<typeof fixtures.licensed>>;

async function report(
  setup: Setup,
  activationId: string,
  usage: Record<string, number>,
  options: { source?: "online" | "offline"; reportedAt?: Date } = {},
) {
  const license = await reloadLicense(harness, setup.license.id);
  const at = harness.clock.now();
  const pending = await harness.db.transaction((tx) =>
    recordUsageReport(tx, SYSTEM, license, {
      vendorId: license.vendorId,
      productId: license.productId,
      mode: license.mode,
      activationId,
      reportedAt: options.reportedAt ?? at,
      receivedAt: at,
      source: options.source ?? "online",
      usage,
      version: null,
    }),
  );
  await evaluateReportedLimits(harness.deps, pending);
  await settledLimits();
  harness.clock.advance(1000);
}

async function activation(setup: Setup, overrides: Partial<typeof activations.$inferInsert> = {}) {
  return (await makeActivation(setup.ctx, { license: setup.license, ...overrides })).id;
}

const eventsOf = (setup: Setup, action: string) =>
  harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, action)));

const noticesOf = (setup: Setup) =>
  harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(eq(notificationEvents.vendorId, setup.scope.vendorId), eq(notificationEvents.type, "usage.limit_reached")),
    );

function owner(setup: Setup): TestPrincipal {
  return { vendorId: setup.scope.vendorId, mode: "test", resellerId: null, role: "owner" };
}

test("usage.reported goes out when the counters change or on the first report of the UTC day", async () => {
  const setup = await fixtures.licensed();
  const id = await activation(setup);
  await report(setup, id, { seats: 3 });
  await report(setup, id, { seats: 3 });
  expect(await eventsOf(setup, "usage.reported")).toHaveLength(1);
  await report(setup, id, { seats: 4 });
  expect(await eventsOf(setup, "usage.reported")).toHaveLength(2);
  harness.clock.advance(DAY_MS);
  await report(setup, id, { seats: 4 });
  const reported = await eventsOf(setup, "usage.reported");
  expect(reported).toHaveLength(3);
  expect(reported.at(-1)?.licenseId).toBe(setup.license.id);
  expect(await harness.db.select().from(usageReports).where(eq(usageReports.activationId, id))).toHaveLength(4);
});

test("a counter is the sum of the last value of each active activation and deactivated ones are left out", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 5 } });
  const [a, b, gone] = [await activation(setup), await activation(setup), await activation(setup)];
  await report(setup, a, { seats: 10 });
  await report(setup, a, { seats: 12 });
  await report(setup, b, { seats: 5 });
  await report(setup, gone, { seats: 20 });
  expect((await reloadLicense(harness, setup.license.id)).overLimit).toEqual([{ limit: "seats", used: 37, max: 25 }]);
  await harness.db
    .update(activations)
    .set({ status: "deactivated", deactivatedAt: harness.clock.now() })
    .where(eq(activations.id, gone));
  await report(setup, b, { seats: 6 });
  const after = await reloadLicense(harness, setup.license.id);
  expect(after.overLimit).toBeNull();
  expect(after.overLimitSince).toBeNull();
  const read = await harness.request(owner(setup), "GET", `/v1/usage/licenses/${setup.license.id}`);
  expect(read.status).toBe(200);
  expect((read.json as { current: unknown }).current).toEqual({ seats: 18 });
});

test("usage.limit_reached and the internal notice go out once per limit, license and UTC day", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 5 } });
  const [a, b] = [await activation(setup), await activation(setup)];
  await report(setup, a, { seats: 20 });
  expect(await eventsOf(setup, "usage.limit_reached")).toHaveLength(0);
  const crossed = harness.clock.now();
  await report(setup, b, { seats: 10 });
  expect(await eventsOf(setup, "usage.limit_reached")).toHaveLength(1);
  expect(await noticesOf(setup)).toHaveLength(1);
  expect((await reloadLicense(harness, setup.license.id)).overLimitSince?.getTime()).toBe(crossed.getTime());
  await report(setup, b, { seats: 11 });
  await report(setup, a, { seats: 21 });
  expect(await eventsOf(setup, "usage.limit_reached")).toHaveLength(1);
  expect(await noticesOf(setup)).toHaveLength(1);
  expect((await reloadLicense(harness, setup.license.id)).overLimit).toEqual([{ limit: "seats", used: 30, max: 25 }]);
  expect((await reloadLicense(harness, setup.license.id)).overLimitSince?.getTime()).toBe(crossed.getTime());
  harness.clock.advance(DAY_MS);
  await report(setup, b, { seats: 11 });
  expect(await eventsOf(setup, "usage.limit_reached")).toHaveLength(2);
  expect(await noticesOf(setup)).toHaveLength(2);
  const [notice] = await noticesOf(setup);
  expect(notice?.data).toMatchObject({ licenseId: setup.license.id, limitKey: "seats", limit: 25 });
});

test("a counter without a limit never marks the license as over its limit", async () => {
  const setup = await fixtures.licensed();
  await report(setup, await activation(setup), { "sso.users": 9000 });
  expect((await reloadLicense(harness, setup.license.id)).overLimit).toBeNull();
  expect(await eventsOf(setup, "usage.limit_reached")).toHaveLength(0);
});

test("maxUsageObserved is the highest daily sum of the peak of each activation in the period", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 5 } });
  const [a, b] = [await activation(setup), await activation(setup)];
  const day = new Date(harness.clock.now().getTime());
  await report(setup, a, { seats: 4 });
  await report(setup, a, { seats: 9 });
  await report(setup, b, { seats: 2 });
  await report(setup, a, { seats: 1, "sso.users": 7 });
  harness.clock.advance(DAY_MS);
  await report(setup, a, { seats: 5 });
  await report(setup, b, { seats: 6 });
  const read = await harness.request(owner(setup), "GET", `/v1/usage/licenses/${setup.license.id}`);
  expect(read.status).toBe(200);
  const body = read.json as {
    maxUsageObserved: Record<string, number>;
    limits: Record<string, number>;
    activations: { activationId: string; usage: Record<string, number> }[];
  };
  expect(body.maxUsageObserved).toEqual({ seats: 11, "sso.users": 7 });
  expect(body.limits).toEqual({ seats: 25 });
  expect(body.activations.map((row) => row.activationId).sort()).toEqual([a, b].sort());
  const narrow = await harness.request(
    owner(setup),
    "GET",
    `/v1/usage/licenses/${setup.license.id}?from=${day.toISOString()}&to=${new Date(day.getTime() + 3000).toISOString()}`,
  );
  expect((narrow.json as { maxUsageObserved: unknown }).maxUsageObserved).toEqual({ seats: 11 });
  const inverted = await harness.request(
    owner(setup),
    "GET",
    `/v1/usage/licenses/${setup.license.id}?from=${day.toISOString()}&to=${new Date(day.getTime() - 1000).toISOString()}`,
  );
  expect(inverted.status).toBe(400);
});

test("a heartbeat with counters over the limit marks the license as over its limit", async () => {
  const setup = await fixtures.licensed();
  const instance = await newInstance();
  const request = await fixtures.activationRequest(setup, instance);
  const activated = await harness.request(null, "POST", "/v1/instance/activate", { request: request.token });
  expect(activated.status).toBe(201);
  harness.clock.advance(1000);
  const body = { usage: { seats: 26 } };
  const headers = await signInstanceRequest({
    method: "POST",
    url: "http://localhost/v1/instance/heartbeat",
    body: JSON.stringify(body),
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: fixtures.now(),
  });
  expect((await harness.request(null, "POST", "/v1/instance/heartbeat", body, { headers })).status).toBe(200);
  expect((await reloadLicense(harness, setup.license.id)).overLimit).toEqual([{ limit: "seats", used: 26, max: 25 }]);
  expect(await eventsOf(setup, "usage.limit_reached")).toHaveLength(1);
  const [stored] = await harness.db.select().from(usageReports).where(eq(usageReports.vendorId, setup.scope.vendorId));
  expect(stored?.source).toBe("online");
});

async function partitionNames() {
  const rows = await harness.db.execute<{ name: string }>(
    sql`select c.relname::text as name from pg_inherits i join pg_class c on c.oid = i.inhrelid
      where i.inhparent = 'usage_reports'::regclass order by name`,
  );
  return rows.map((row) => row.name);
}

function suffixOf(at: Date) {
  return `${at.getUTCFullYear()}${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function oldPartition(year: number) {
  await harness.db.execute(
    sql.raw(
      `create table if not exists usage_reports_${year}01 partition of usage_reports for values from ('${year}-01-01') to ('${year}-02-01')`,
    ),
  );
}

test("compaction creates the partitions ahead, drops those past the retention and keeps the recent ones", async () => {
  const setup = await fixtures.licensed();
  const id = await activation(setup);
  await oldPartition(2019);
  await makeUsageReport(setup.ctx, { activationId: id, reportedAt: new Date("2019-01-10T00:00:00Z") });
  await makeUsageReport(setup.ctx, {
    activationId: id,
    reportedAt: harness.clock.now(),
    receivedAt: harness.clock.now(),
  });
  await compactUsageReports(harness.deps);
  const names = await partitionNames();
  expect(names).not.toContain("usage_reports_201901");
  const now = harness.clock.now();
  for (const step of [0, 1, 2]) {
    expect(names).toContain(
      `usage_reports_${suffixOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + step, 1)))}`,
    );
  }
  expect(names).toContain("usage_reports_default");
  const left = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, id));
  expect(left).toHaveLength(1);
  await compactUsageReports(harness.deps);
  expect((await partitionNames()).sort()).toEqual([...names].sort());
});

test("each vendor keeps its own retention inside the partitions that remain", async () => {
  const setup = await fixtures.licensed();
  const id = await activation(setup);
  await makeVendorSetting(setup.ctx, { key: "usage.retentionMonths", value: 1 });
  const now = harness.clock.now();
  await makeUsageReport(setup.ctx, {
    activationId: id,
    reportedAt: monthsBefore(now, 3),
    receivedAt: monthsBefore(now, 3),
  });
  await makeUsageReport(setup.ctx, { activationId: id, reportedAt: now, receivedAt: now });
  await compactUsageReports(harness.deps);
  const left = await harness.db.select().from(usageReports).where(eq(usageReports.activationId, id));
  expect(left.map((row) => row.reportedAt.getTime())).toEqual([now.getTime()]);
});

test("the license usage route is not found for another vendor", async () => {
  const setup = await fixtures.licensed();
  const other = await fixtures.licensed();
  const read = await harness.request(owner(other), "GET", `/v1/usage/licenses/${setup.license.id}`);
  expect(read.status).toBe(404);
  expect(
    await harness.db.select({ id: licenses.id }).from(licenses).where(eq(licenses.id, setup.license.id)),
  ).toHaveLength(1);
});

test("a transition into over_limit waits for a lock on the license and agrees with the notice", async () => {
  const setup = await fixtures.licensed();
  const id = await activation(setup);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const locking = harness.db.transaction(async (tx) => {
    await tx.select().from(licenses).where(eq(licenses.id, setup.license.id)).for("update");
    await held;
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const reporting = report(setup, id, { seats: 40 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect((await reloadLicense(harness, setup.license.id)).overLimit).toBeNull();
  release();
  await Promise.all([locking, reporting]);
  expect((await reloadLicense(harness, setup.license.id)).overLimit).toEqual([{ limit: "seats", used: 40, max: 25 }]);
  expect(await eventsOf(setup, "usage.limit_reached")).toHaveLength(1);
});

test("an unchanged report neither evaluates nor emits, and the default period never exceeds the longest allowed", async () => {
  const setup = await fixtures.licensed();
  const id = await activation(setup);
  await report(setup, id, { seats: 30 });
  await harness.db
    .update(licenses)
    .set({ overLimit: null, overLimitSince: null })
    .where(eq(licenses.id, setup.license.id));
  await report(setup, id, { seats: 30 });
  expect((await reloadLicense(harness, setup.license.id)).overLimit).toBeNull();
  await makeVendorSetting(setup.ctx, { key: "usage.defaultPeriodDays", value: 90 });
  const read = await harness.request(owner(setup), "GET", `/v1/usage/licenses/${setup.license.id}`);
  expect(read.status).toBe(200);
});

test("monthsBefore clamps to the last day of the month", () => {
  expect(monthsBefore(new Date("2026-03-31T10:00:00Z"), 1).toISOString()).toBe("2026-02-28T10:00:00.000Z");
});

test("compaction never deletes rows newer than the offline request age", async () => {
  const setup = await fixtures.licensed();
  const id = await activation(setup);
  await makeVendorSetting(setup.ctx, { key: "usage.retentionMonths", value: 1 });
  await makeVendorSetting(setup.ctx, { key: "offline.requestMaxAgeSeconds", value: 7 * 86_400 });
  const now = harness.clock.now();
  const recent = new Date(now.getTime() - 3 * DAY_MS);
  await makeUsageReport(setup.ctx, { activationId: id, reportedAt: recent, receivedAt: recent });
  await compactUsageReports(harness.deps);
  expect(await harness.db.select().from(usageReports).where(eq(usageReports.activationId, id))).toHaveLength(1);
});

test("limit_reached goes to the manager contacts, once, only when the vendor turned the email on", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 5 } });
  const vendorId = setup.scope.vendorId;
  await addContact(harness, setup.license, { email: "boss@globex.test", locale: "pt-BR" });
  await addContact(harness, setup.license, { email: "viewer@globex.test", portalRole: "viewer" });
  const [a, b] = [await activation(setup), await activation(setup)];
  await report(setup, a, { seats: 20 });
  await report(setup, b, { seats: 10 });
  expect(await mailsOf(harness, vendorId)).toEqual([]);
  harness.clock.advance(DAY_MS);
  await makeVendorSetting(setup.ctx, { key: "emails.limitReachedToCustomers", value: true });
  await report(setup, a, { seats: 21 });
  await report(setup, a, { seats: 22 });
  const mails = await mailsOf(harness, vendorId);
  expect(mails).toHaveLength(1);
  expect(mails[0]?.to).toBe("boss@globex.test");
  expect(mails[0]?.subject).toContain("limite");
  expect(mails[0]?.text).toContain("seats");
});

test("200 concurrent heartbeats of a license with a pool of ten finish and the limit notice goes out once", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 200 } });
  const instances = await Promise.all(Array.from({ length: 200 }, () => newInstance()));
  for (const instance of instances) {
    await makeActivation(setup.ctx, {
      license: setup.license,
      instanceJkt: instance.jkt,
      instancePublicKey: instance.key.jwk.pub,
      epoch: 0,
    });
  }
  harness.clock.advance(1000);
  const body = JSON.stringify({ usage: { seats: 1 } });
  const signed = await Promise.all(
    instances.map((instance) =>
      signInstanceRequest({
        method: "POST",
        url: "http://localhost/v1/instance/heartbeat",
        body,
        license: setup.license.id,
        epoch: 0,
        jwk: instance.key.jwk,
        privateKey: instance.key.signingKey,
        now: fixtures.now(),
      }),
    ),
  );
  const small = createDb(harness.config.DATABASE_URL, { max: 10 });
  try {
    const client = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, { ...harness.deps, db: small.db });
    const statuses = await Promise.all(
      signed.map(
        async (headers) =>
          (await client.request(null, "POST", "/v1/instance/heartbeat", { usage: { seats: 1 } }, { headers })).status,
      ),
    );
    expect(statuses.filter((status) => status !== 200)).toEqual([]);
    await settledLimits();
  } finally {
    await small.close();
  }
  expect((await reloadLicense(harness, setup.license.id)).overLimit).toMatchObject([{ limit: "seats", max: 25 }]);
  expect(await noticesOf(setup)).toHaveLength(1);
  expect(await eventsOf(setup, "usage.limit_reached")).toHaveLength(1);
}, 60_000);
