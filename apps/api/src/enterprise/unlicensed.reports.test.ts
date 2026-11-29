import { afterEach, expect, test } from "bun:test";
import { reportRuns } from "@marquekey/db/enterprise/reports";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { count, eq } from "drizzle-orm";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { runReports } from "./reports/reports.runs.ts";
import { endCustomer, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_reports");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
const random = seededRandom("unlicensed-reports");

afterEach(lab.reset);

async function world() {
  const vendorId = fixtureId(random, "ven_");
  const owner: TestPrincipal = { vendorId, mode: "live", resellerId: null };
  expect((await harness.request(owner, "GET", "/v1/reports/runs")).status).toBe(200);
  const made = await harness.request(owner, "POST", "/v1/reports/advanced/cohorts", { months: 3 });
  expect(made.status, made.text).toBe(201);
  const schedule = await harness.request(owner, "POST", "/v1/reports/advanced/churn", {
    months: 3,
    schedule: "0 9 * * *",
  });
  expect(schedule.status, schedule.text).toBe(201);
  expect(await runReports(harness.deps)).toBeGreaterThanOrEqual(1);
  const runId = (made.json as { id: string }).id;
  const file = await harness.request(owner, "GET", `/v1/reports/runs/${runId}/download`);
  expect(file.status).toBe(200);
  const runs = async () =>
    (await harness.db.select({ n: count() }).from(reportRuns).where(eq(reportRuns.vendorId, vendorId)))[0]?.n ?? 0;
  return { vendorId, owner, runId, text: file.text, scheduleId: (schedule.json as { id: string }).id, runs };
}

test("new advanced reports are closed without reports.advanced", async () => {
  const { owner, runs } = await world();
  const locked = await lab.lock();
  const before = await runs();
  for (const kind of ["cohorts", "trial_funnel", "churn", "mrr_movements"]) {
    expectNotLicensed(
      await locked.app.request(owner, "POST", `/v1/reports/advanced/${kind}`, { months: 3 }),
      "reports.advanced",
    );
  }
  expect(await runs()).toBe(before);
});

test("scheduled reports do not run without reports.advanced and the schedule is kept", async () => {
  const { owner, runs, scheduleId } = await world();
  const locked = await lab.lock();
  const before = await runs();
  harness.clock.advance(2 * 86_400_000);
  expect(await runReports(locked.deps)).toBe(0);
  expect(await runs()).toBe(before);
  const listed = await locked.app.request(owner, "GET", "/v1/reports/schedules");
  expect(listed.status).toBe(200);
  expect((listed.json as { data: { id: string }[] }).data.map((item) => item.id)).toContain(scheduleId);
  expect(await runReports(harness.deps)).toBeGreaterThanOrEqual(1);
});

test("generated files stay downloadable and listable without reports.advanced", async () => {
  const { owner, runId, text } = await world();
  const locked = await lab.lock();
  const listed = await locked.app.request(owner, "GET", "/v1/reports/runs");
  expect(listed.status).toBe(200);
  expect((listed.json as { data: { id: string }[] }).data.map((run) => run.id)).toContain(runId);
  expect((await locked.app.request(owner, "GET", `/v1/reports/runs/${runId}`)).status).toBe(200);
  const file = await locked.app.request(owner, "GET", `/v1/reports/runs/${runId}/download`);
  expect(file.status).toBe(200);
  expect(file.text).toBe(text);
});

test("Community reports and an end customer instance keep working without reports.advanced", async () => {
  const setup = await fixtures.licensed();
  const customer = endCustomer(harness, setup);
  await customer.activate();
  const locked = await lab.lock();
  await customer.refresh(locked.app.request);
  const community = await locked.app.request(setup.owner, "GET", "/v1/reports/emission");
  expect(community.status).toBe(200);
});
