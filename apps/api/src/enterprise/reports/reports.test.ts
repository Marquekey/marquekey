import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { emailOutbox } from "@marquekey/db/emails";
import { reportRuns } from "@marquekey/db/enterprise/reports";
import { events } from "@marquekey/db/events";
import { resellers } from "@marquekey/db/resellers";
import { vendorSettings } from "@marquekey/db/settings";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicenseCommercial } from "@marquekey/db/testing/license-commercial.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStoreCustomer } from "@marquekey/db/testing/store-users.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { makeTrial, makeTrialClaim } from "@marquekey/db/testing/trials.factory";
import { addDays, addHours } from "@marquekey/platform/time";
import { and, eq, like } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { reportRunAad, runReports } from "./reports.runs.ts";

const random = seededRandom("reports-advanced");
const harness = useHarness("reports_advanced");

const NOW = new Date("2026-01-15T00:00:00.000Z");
const at = (text: string) => new Date(`${text}Z`);

let counter = 0;

function tenant() {
  const vendorId = fixtureId(random, "ven_");
  const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "live",
    resellerId: null,
    ...extra,
  });
  return { vendorId, owner };
}

async function boot(vendorId: string) {
  const owner: TestPrincipal = { vendorId, mode: "live", resellerId: null };
  expect((await harness.request(owner, "GET", "/v1/reports/runs")).status).toBe(200);
  const base = createFixtureContext(harness.sql, {
    seed: `reports-advanced:${counter++}`,
    tenant: { vendorId, productId: fixtureId(random, "prd_"), mode: "live", resellerId: null },
  });
  return seedSharedProduct(base);
}

interface Seeded {
  ctx: FixtureContext;
  vendorId: string;
  owner: (extra?: Partial<TestPrincipal>) => TestPrincipal;
  hidden: string;
  shown: string;
}

async function seed(): Promise<Seeded> {
  const { vendorId, owner } = tenant();
  const ctx = await boot(vendorId);
  const connection = await makeStripeConnection(ctx);
  const planA = await makePlan(ctx, { name: "Plan A" });
  const planB = await makePlan(ctx, { name: "Plan B" });
  const licenseOf = async (
    plan: typeof planA,
    created: string,
    license: Partial<Parameters<typeof makeLicense>[1]>,
    commercial: Partial<Parameters<typeof makeLicenseCommercial>[1]>,
    scope: FixtureContext = ctx,
  ) => {
    const customer = await makeCustomer(scope);
    const row = await makeLicense(scope, {
      plan,
      customer,
      createdAt: at(created),
      updatedAt: at(created),
      ...license,
    });
    await makeLicenseCommercial(scope, { license: row, ...commercial });
    return row;
  };
  const l1 = await licenseOf(
    planA,
    "2025-11-05T10:00:00",
    { term: "subscription", contractEndsAt: at("2026-06-01T00:00:00") },
    { channel: "store", interval: "P1M", priceAmount: 1000, supportAmount: 200 },
  );
  const l2 = await licenseOf(
    planA,
    "2025-11-20T10:00:00",
    {
      term: "subscription",
      contractEndsAt: at("2026-06-01T00:00:00"),
      status: "revoked",
      updatedAt: at("2025-12-10T10:00:00"),
    },
    { channel: "sales", interval: "P1Y", priceAmount: 120_000 },
  );
  const l3 = await licenseOf(
    planB,
    "2025-11-25T10:00:00",
    { term: "fixed", contractEndsAt: at("2025-12-31T00:00:00") },
    { channel: "sales", interval: "P1Y", supportAmount: 24_000 },
  );
  await licenseOf(planA, "2025-12-03T10:00:00", { term: "perpetual" }, { channel: "sales", supportAmount: 6000 });
  const l5 = await licenseOf(
    planB,
    "2025-12-15T10:00:00",
    {
      term: "subscription",
      contractEndsAt: at("2026-07-01T00:00:00"),
      status: "suspended",
      suspensionReason: "dunning",
      updatedAt: at("2026-01-05T08:00:00"),
    },
    { channel: "store", interval: "P1M", priceAmount: 500 },
  );
  const l6 = await licenseOf(
    planA,
    "2025-12-20T10:00:00",
    { term: "subscription", contractEndsAt: at("2026-07-01T00:00:00") },
    { channel: "store", interval: "P1M", priceAmount: 2000 },
  );
  const l9 = await licenseOf(
    planA,
    "2025-10-15T10:00:00",
    { term: "subscription", contractEndsAt: at("2026-08-01T00:00:00") },
    { channel: "store", interval: "P1M", priceAmount: 1500 },
  );
  const shownId = fixtureId(random, "rsl_");
  const hiddenId = fixtureId(random, "rsl_");
  const viaReseller = async (resellerId: string, access: "aggregate" | "full", created: string) => {
    const scope = { ...ctx, tenant: { ...ctx.tenant, resellerId } };
    await makeReseller(scope, { vendorAccess: access });
    const plan = await makePlan(scope, { name: "Reseller plan" });
    await licenseOf(
      plan,
      created,
      { term: "subscription", contractEndsAt: at("2026-06-01T00:00:00") },
      { channel: "sales", interval: "P1Y", priceAmount: 12_000 },
      scope,
    );
  };
  await viaReseller(shownId, "full", "2025-11-10T10:00:00");
  await viaReseller(hiddenId, "aggregate", "2025-11-12T10:00:00");

  const evidence = async (license: { id: string }, action: string, when: string, data: Record<string, unknown> = {}) =>
    makeEvent(ctx, { licenseId: license.id, at: at(when), action, data });
  await evidence(l2, "license.revoked", "2025-12-10T10:00:00");
  await evidence(l3, "license.expired", "2025-12-31T01:00:00");
  await evidence(l5, "license.suspended", "2026-01-05T08:00:00", { reason: "dunning" });
  await evidence(l6, "license.updated", "2026-01-10T10:00:00", {
    changed: ["commercial"],
    annualAmount: { from: 12_000, to: 24_000 },
  });
  await evidence(l9, "license.suspended", "2025-11-20T09:00:00");
  await evidence(l9, "license.resumed", "2025-12-05T09:00:00");

  const subscription = (license: typeof l1, status: "canceled" | "unpaid" | "past_due", updated: string) =>
    makeSubscription(ctx, { license, connection, status, updatedAt: at(updated) });
  await subscription(l1, "canceled", "2025-12-20T00:00:00");
  await subscription(l6, "unpaid", "2026-01-08T00:00:00");
  await subscription(l5, "past_due", "2026-01-09T00:00:00");
  await subscription(l9, "canceled", "2025-10-30T00:00:00");

  const trialOf = async (
    source: "store" | "sales",
    created: string,
    extra: { claimed?: string; activated?: string; converted?: string; selfExtended?: string; salesExtended?: number },
  ) => {
    const customer = await makeCustomer(ctx);
    const license = await makeLicense(ctx, {
      plan: planA,
      customer,
      term: "trial",
      contractEndsAt: at("2026-03-01T00:00:00"),
      createdAt: at("2025-09-01T00:00:00"),
    });
    const storeCustomer = source === "store" ? await makeStoreCustomer(ctx) : null;
    const trial = await makeTrial(ctx, {
      license,
      customer,
      storeCustomer: storeCustomer ?? ({ id: null } as never),
      source,
      createdAt: at(created),
      endsAt: at("2026-03-01T00:00:00"),
      ...(extra.selfExtended ? { selfExtendedAt: at(extra.selfExtended) } : {}),
      ...(extra.salesExtended ? { salesExtendedSeconds: extra.salesExtended } : {}),
      ...(extra.converted ? { convertedAt: at(extra.converted) } : {}),
    });
    if (extra.claimed) {
      await makeTrialClaim(ctx, { trial, claimedAt: at(extra.claimed) });
    }
    if (extra.activated) {
      await makeActivation(ctx, { license, firstSeenAt: at(extra.activated), lastSeenAt: at(extra.activated) });
    }
  };
  await trialOf("store", "2025-11-02T00:00:00", {
    claimed: "2025-11-02T06:00:00",
    activated: "2025-11-03T00:00:00",
    selfExtended: "2025-11-05T00:00:00",
    converted: "2025-11-10T00:00:00",
  });
  await trialOf("store", "2025-11-05T12:00:00", { claimed: "2025-11-06T00:00:00", activated: "2025-11-06T12:00:00" });
  await trialOf("sales", "2025-11-08T00:00:00", { salesExtended: 86_400, converted: "2025-11-12T00:00:00" });
  await trialOf("store", "2025-12-01T00:00:00", {});
  await trialOf("store", "2025-12-10T00:00:00", {
    claimed: "2025-12-10T02:00:00",
    activated: "2025-12-12T00:00:00",
    converted: "2025-12-15T00:00:00",
  });
  return { ctx, vendorId, owner, hidden: hiddenId, shown: shownId };
}

async function build(seeded: Seeded, kind: string, body: object = { months: 3 }, principal = seeded.owner()) {
  harness.clock.set(NOW);
  const created = await harness.request(principal, "POST", `/v1/reports/advanced/${kind}`, body);
  expect(created.status).toBe(201);
  const id = (created.json as { id: string }).id;
  expect(await runReports(harness.deps)).toBeGreaterThanOrEqual(1);
  const run = await harness.request(principal, "GET", `/v1/reports/runs/${id}`);
  expect(run.json).toMatchObject({ id, status: "ready" });
  const file = await harness.request(principal, "GET", `/v1/reports/runs/${id}/download`);
  expect(file.status).toBe(200);
  return { id, text: file.text, sha256: file.headers.get("x-content-sha256") };
}

test("cohorts count the licenses of each month and how many are still active in each following month", async () => {
  const seeded = await seed();
  const built = await build(seeded, "cohorts");
  expect(built.text).toBe(
    [
      "cohort,group,month_offset,size,active,retention",
      "2025-11,all,0,4,4,1.0000",
      "2025-11,all,1,4,2,0.5000",
      "2025-11,all,2,4,2,0.5000",
      "2025-12,all,0,3,3,1.0000",
      "2025-12,all,1,3,3,1.0000",
      "",
    ].join("\n"),
  );
  expect(built.sha256).toBe(createHash("sha256").update(built.text, "utf8").digest("hex"));
  const byChannel = await build(seeded, "cohorts", { months: 3, groupBy: "channel" });
  expect(byChannel.text).toBe(
    [
      "cohort,group,month_offset,size,active,retention",
      "2025-11,sales,0,3,3,1.0000",
      "2025-11,sales,1,3,1,0.3333",
      "2025-11,sales,2,3,1,0.3333",
      "2025-11,store,0,1,1,1.0000",
      "2025-11,store,1,1,1,1.0000",
      "2025-11,store,2,1,1,1.0000",
      "2025-12,sales,0,1,1,1.0000",
      "2025-12,sales,1,1,1,1.0000",
      "2025-12,store,0,2,2,1.0000",
      "2025-12,store,1,2,2,1.0000",
      "",
    ].join("\n"),
  );
  const byReseller = await build(seeded, "cohorts", { months: 3, groupBy: "reseller" });
  const lines = byReseller.text.split("\n");
  expect(lines.slice(0, 4)).toEqual([
    "cohort,group,month_offset,size,active,retention",
    "2025-11,direct,0,3,3,1.0000",
    "2025-11,direct,1,3,1,0.3333",
    "2025-11,direct,2,3,1,0.3333",
  ]);
  expect(lines.slice(4, 7)).toEqual([
    `2025-11,${seeded.shown},0,1,1,1.0000`,
    `2025-11,${seeded.shown},1,1,1,1.0000`,
    `2025-11,${seeded.shown},2,1,1,1.0000`,
  ]);
  expect(byReseller.text).not.toContain(seeded.hidden);
  await harness.db.update(resellers).set({ vendorAccess: "full" }).where(eq(resellers.id, seeded.hidden));
  const everyone = await build(seeded, "cohorts", { months: 3 });
  expect(everyone.text.split("\n").slice(1, 4)).toEqual([
    "2025-11,all,0,5,5,1.0000",
    "2025-11,all,1,5,3,0.6000",
    "2025-11,all,2,5,3,0.6000",
  ]);
});

test("the trial funnel counts each step by month and source with the median hours between steps", async () => {
  const seeded = await seed();
  const built = await build(seeded, "trial_funnel");
  expect(built.text).toBe(
    [
      "month,source,started,claimed,activated,extended,converted,conversion_rate,median_claim_hours,median_first_activation_hours,median_conversion_hours",
      "2025-11,all,3,2,2,2,2,0.6667,9.00,24.00,144.00",
      "2025-11,sales,1,0,0,1,1,1.0000,,,96.00",
      "2025-11,store,2,2,2,1,1,0.5000,9.00,24.00,192.00",
      "2025-12,all,2,1,1,0,1,0.5000,2.00,48.00,120.00",
      "2025-12,store,2,1,1,0,1,0.5000,2.00,48.00,120.00",
      "",
    ].join("\n"),
  );
});

test("churn counts what ended without renewing by month, entity and reason", async () => {
  const seeded = await seed();
  const built = await build(seeded, "churn");
  expect(built.text).toBe(
    [
      "month,entity,reason,count",
      "2025-12,license,contract_ended,1",
      "2025-12,license,revoked,1",
      "2025-12,subscription,canceled,1",
      "2026-01,license,dunning,1",
      "2026-01,subscription,dunning,1",
      "",
    ].join("\n"),
  );
});

test("the MRR movements split new, expansion, contraction, churn and reactivation by month", async () => {
  const seeded = await seed();
  const built = await build(seeded, "mrr_movements");
  expect(built.text).toBe(
    [
      "month,currency,new,expansion,contraction,churn,reactivation,net",
      "2025-11,usd,14200,0,0,1500,0,12700",
      "2025-12,usd,2000,0,0,12000,1500,-8500",
      "2026-01,usd,0,1000,0,500,0,500",
      "",
    ].join("\n"),
  );
});

test("a shorter MRR window reads the state left by the history before it and gives the same month", async () => {
  const seeded = await seed();
  const built = await build(seeded, "mrr_movements", { months: 1 });
  expect(built.text).toBe(
    ["month,currency,new,expansion,contraction,churn,reactivation,net", "2026-01,usd,0,1000,0,500,0,500", ""].join(
      "\n",
    ),
  );
});

test("the file is sealed with the vendor key and its own AAD, and test mode never sees live data", async () => {
  const seeded = await seed();
  const built = await build(seeded, "churn");
  const [row] = await harness.db.select().from(reportRuns).where(eq(reportRuns.id, built.id));
  expect(row?.bytesEnc).toBeTruthy();
  expect(row?.bytesEnc).not.toContain("contract_ended");
  const opened = await harness.deps.secrets.open(
    harness.db,
    { vendorId: seeded.vendorId },
    row?.bytesEnc ?? "",
    reportRunAad({ id: built.id }),
  );
  expect(opened).toBe(built.text);
  const test = await build(seeded, "churn", { months: 3 }, seeded.owner({ mode: "test" }));
  expect(test.text).toBe("month,entity,reason,count\n");
  const live = await harness.request(
    seeded.owner({ mode: "test", credential: "api_key" }),
    "GET",
    `/v1/reports/runs/${built.id}/download`,
  );
  expect(live.status).toBe(422);
  expect(live.json).toMatchObject({ code: "mode_mismatch" });
});

test("the files expire after the vendor ttl and the list only shows the runs of the vendor", async () => {
  const seeded = await seed();
  const other = await seed();
  const built = await build(seeded, "churn");
  const mine = await harness.request(seeded.owner(), "GET", "/v1/reports/runs?kind=churn");
  expect((mine.json as { data: { id: string }[] }).data.map((item) => item.id)).toEqual([built.id]);
  const theirs = await harness.request(other.owner(), "GET", `/v1/reports/runs/${built.id}`);
  expect(theirs.status).toBe(404);
  harness.clock.set(addHours(NOW, 169));
  await runReports(harness.deps);
  expect((await harness.request(seeded.owner(), "GET", `/v1/reports/runs/${built.id}/download`)).status).toBe(404);
  expect((await harness.request(seeded.owner(), "GET", "/v1/reports/runs")).json).toMatchObject({ data: [] });
});

test("resellers, product keys and bad input are refused", async () => {
  const seeded = await seed();
  const reseller = await harness.request(
    { vendorId: seeded.vendorId, mode: "live", resellerId: seeded.shown },
    "POST",
    "/v1/reports/advanced/churn",
    { months: 3 },
  );
  expect(reseller.status).toBe(403);
  const restricted = await harness.request(
    seeded.owner({ credential: "api_key", productIds: [seeded.ctx.tenant.productId] }),
    "POST",
    "/v1/reports/advanced/churn",
    { months: 3 },
  );
  expect(restricted.status).toBe(403);
  const tooLong = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", { months: 61 });
  expect(tooLong.status).toBe(400);
  const farBack = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", { months: 25 });
  expect(farBack.status).toBe(400);
  const group = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", { groupBy: "plan" });
  expect(group.status).toBe(400);
  const product = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", {
    productId: "prod_unknown",
  });
  expect(product.status).toBe(404);
  const recipients = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", {
    recipients: ["someone@example.test"],
  });
  expect(recipients.status).toBe(400);
});

test("a session without a recent reauthentication cannot request or schedule a report, and an API key can", async () => {
  const seeded = await seed();
  harness.clock.set(NOW);
  const stale = seeded.owner({ authenticatedAt: addDays(NOW, -30) });
  const run = await harness.request(stale, "POST", "/v1/reports/advanced/churn", { months: 3 });
  expect(run.json).toMatchObject({ code: "reauth_required" });
  const scheduled = await harness.request(stale, "POST", "/v1/reports/advanced/churn", { schedule: "0 9 * * *" });
  expect(scheduled.json).toMatchObject({ code: "reauth_required" });
  expect(await harness.db.select().from(reportRuns).where(eq(reportRuns.vendorId, seeded.vendorId))).toHaveLength(0);
  const fresh = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", { months: 3 });
  expect(fresh.status).toBe(201);
  const key = await harness.request(seeded.owner({ credential: "api_key" }), "POST", "/v1/reports/advanced/churn", {
    months: 3,
  });
  expect(key.status).toBe(201);
  await harness.db.delete(reportRuns).where(eq(reportRuns.vendorId, seeded.vendorId));
});

test("concurrent schedules in the last free place leave one and refuse the others", async () => {
  const seeded = await seed();
  harness.clock.set(NOW);
  await harness.db
    .insert(vendorSettings)
    .values({ vendorId: seeded.vendorId, key: "reports.advanced.maxSchedules", value: 1 });
  const answers = await Promise.all(
    Array.from({ length: 6 }, () =>
      harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", { schedule: "0 9 * * *" }),
    ),
  );
  expect(answers.map((answer) => answer.status).sort()).toEqual([201, 400, 400, 400, 400, 400]);
  const stored = await harness.db.select().from(reportRuns).where(eq(reportRuns.vendorId, seeded.vendorId));
  expect(stored).toHaveLength(1);
  await harness.db.delete(reportRuns).where(eq(reportRuns.vendorId, seeded.vendorId));
});

test("a schedule makes a run when its cron is due, emails only users of the vendor and stops with the schedule", async () => {
  const seeded = await seed();
  harness.clock.set(NOW);
  const rows = await harness.sql`
    select u.email from memberships m join users u on u.id = m.user_id where m.vendor_id = ${seeded.vendorId}`;
  const member = String(rows[0]?.email);
  const outsider = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", {
    schedule: "0 9 * * *",
    recipients: ["outsider@example.test"],
  });
  expect(outsider.status).toBe(400);
  const invalid = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", { schedule: "0 9 *" });
  expect(invalid.status).toBe(400);
  const created = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", {
    months: 3,
    schedule: "0 9 * * *",
    recipients: [member.toUpperCase()],
  });
  expect(created.status).toBe(201);
  const schedule = created.json as { id: string; schedule: string; recipients: string[] };
  expect(schedule.recipients).toEqual([member.toLowerCase()]);
  const mails = async () =>
    (await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, seeded.vendorId))).length;
  const runsOf = async () =>
    (await harness.request(seeded.owner(), "GET", "/v1/reports/runs")).json as { data: { scheduleId: string }[] };
  const before = await mails();
  expect(await runReports(harness.deps)).toBe(0);
  expect((await runsOf()).data).toHaveLength(0);
  harness.clock.set(at("2026-01-15T09:00:00"));
  expect(await runReports(harness.deps)).toBe(2);
  const first = await runsOf();
  expect(first.data).toHaveLength(1);
  expect(first.data[0]?.scheduleId).toBe(schedule.id);
  expect(await mails()).toBe(before + 1);
  harness.clock.set(at("2026-01-15T09:30:00"));
  expect(await runReports(harness.deps)).toBe(0);
  harness.clock.set(at("2026-01-16T09:00:00"));
  expect(await runReports(harness.deps)).toBe(2);
  expect((await runsOf()).data).toHaveLength(2);
  const listed = await harness.request(seeded.owner(), "GET", "/v1/reports/schedules");
  expect((listed.json as { data: { id: string }[] }).data.map((item) => item.id)).toEqual([schedule.id]);
  expect((await harness.request(seeded.owner(), "DELETE", `/v1/reports/schedules/${schedule.id}`)).status).toBe(200);
  harness.clock.set(at("2026-01-17T09:00:00"));
  expect(await runReports(harness.deps)).toBe(0);
  expect((await harness.request(seeded.owner(), "DELETE", `/v1/reports/schedules/${schedule.id}`)).status).toBe(404);
});

test("unlicensed: new runs are refused, schedules do not run, and what exists can still be read and downloaded", async () => {
  const seeded = await seed();
  const built = await build(seeded, "churn");
  const created = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", {
    months: 3,
    schedule: "0 9 * * *",
  });
  expect(created.status).toBe(201);
  const pending = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/cohorts", { months: 3 });
  expect(pending.status).toBe(201);
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  try {
    const locked: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
    const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, locked);
    const blocked = await app.request(seeded.owner(), "POST", "/v1/reports/advanced/churn", { months: 3 });
    expect(blocked.status).toBe(403);
    expect(blocked.json).toMatchObject({ code: "feature_not_licensed" });
    harness.clock.set(at("2026-01-16T09:00:00"));
    expect(await runReports(locked)).toBe(0);
    expect((await app.request(seeded.owner(), "GET", "/v1/reports/runs")).status).toBe(200);
    expect((await app.request(seeded.owner(), "GET", "/v1/reports/schedules")).status).toBe(200);
    const file = await app.request(seeded.owner(), "GET", `/v1/reports/runs/${built.id}/download`);
    expect(file.status).toBe(200);
    expect(file.text).toBe(built.text);
  } finally {
    await issuer.close();
  }
  harness.clock.set(addDays(NOW, 1));
});

test("requesting, scheduling, downloading and deleting a schedule each leave an event of the vendor", async () => {
  const seeded = await seed();
  const built = await build(seeded, "churn");
  const scheduled = await harness.request(seeded.owner(), "POST", "/v1/reports/advanced/mrr_movements", {
    months: 3,
    schedule: "0 9 * * *",
  });
  expect(scheduled.status).toBe(201);
  const scheduleId = (scheduled.json as { id: string }).id;
  expect((await harness.request(seeded.owner(), "DELETE", `/v1/reports/schedules/${scheduleId}`)).status).toBe(200);
  const rows = await harness.db
    .select({ action: events.action, actorType: events.actorType, data: events.data })
    .from(events)
    .where(and(eq(events.vendorId, seeded.vendorId), like(events.action, "report.%")));
  const byAction = Object.fromEntries(rows.map((row) => [row.action, row]));
  expect(byAction["report.requested"]).toMatchObject({
    actorType: "user",
    data: { runId: built.id, kind: "churn", mode: "live", schedule: null, recipients: 0 },
  });
  expect(byAction["report.downloaded"]).toMatchObject({ data: { runId: built.id, sha256: built.sha256 } });
  expect(byAction["report.scheduled"]).toMatchObject({
    data: { runId: scheduleId, kind: "mrr_movements", schedule: "0 9 * * *" },
  });
  expect(byAction["report.schedule_deleted"]).toMatchObject({ data: { runId: scheduleId } });
});
