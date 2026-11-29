import { beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { activations } from "@marquekey/db/activations";
import { rateLimits } from "@marquekey/db/rate-limits";
import { simulatorRuns } from "@marquekey/db/simulator";
import { makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import { hashLicenseKey } from "@marquekey/platform/secrets";
import { SECONDS } from "@marquekey/platform/time";
import { and, eq, like } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { type LicenseSetup, withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { closeStaleRuns, executeRun, type RunHost, runQueuedSimulations } from "./simulator.run.ts";

const harness = useHarness("simulator");

const host: RunHost = {
  forward: (request, runId) => Promise.resolve(harness.app.fetch(request, { simulatorRun: runId })),
  wait: async (ms) => {
    harness.clock.advance(ms);
  },
};

interface Licensed extends LicenseSetup {
  licenseKey: string;
}

async function licensed(maxActivations: number): Promise<Licensed> {
  const setup = await withLicense(harness, { plan: { maxActivations } });
  const licenseKey = `mk_lic_test_${randomBytes(24).toString("base64url")}`;
  await makeLicenseKey(setup.ctx, { license: setup.license, keyHash: hashLicenseKey(licenseKey) });
  return { ...setup, licenseKey };
}

function principalOf(setup: Licensed) {
  return { vendorId: setup.scope.vendorId, mode: "test" as const, resellerId: null };
}

async function start(setup: Licensed, input: Record<string, unknown> = {}) {
  return harness.request(principalOf(setup), "POST", "/v1/dev/simulator/runs", {
    licenseId: setup.license.id,
    licenseKey: setup.licenseKey,
    scenario: "activate",
    instances: 5,
    minutes: 1,
    ...input,
  });
}

async function runOf(id: string) {
  const [row] = await harness.db.select().from(simulatorRuns).where(eq(simulatorRuns.id, id));
  if (!row) {
    throw new Error("run not found");
  }
  return row;
}

async function openActivations(setup: Licensed) {
  return harness.db
    .select()
    .from(activations)
    .where(and(eq(activations.licenseId, setup.license.id), eq(activations.status, "active")));
}

async function runToEnd(setup: Licensed, input: Record<string, unknown> = {}) {
  const created = await start(setup, input);
  expect(created.status).toBe(201);
  const id = (created.json as { id: string }).id;
  await runQueuedSimulations(harness.deps, host);
  return runOf(id);
}

beforeEach(async () => {
  await harness.db.delete(simulatorRuns);
});

test("activate with 50 instances against a license of 10 ends with 10 accepted, 40 limit errors and no 429", async () => {
  const setup = await licensed(10);
  const run = await runToEnd(setup, { instances: 50 });
  expect(run.status).toBe("completed");
  expect(run.summary).toMatchObject({ accepted: 10, rejected: 40, errors: { instance_limit_reached: 40 } });
  expect(run.summary?.errors.rate_limited).toBeUndefined();
  expect(run.summary?.deactivated).toBe(10);
  expect(run.licenseKeyEnc).toBeNull();
  expect(await openActivations(setup)).toHaveLength(0);
  const buckets = await harness.db
    .select()
    .from(rateLimits)
    .where(like(rateLimits.key, `%:simulator:${run.id}`));
  expect(buckets.length).toBeGreaterThan(0);
});

test("a network request with any header never touches the bucket of a run", async () => {
  const setup = await licensed(2);
  const run = await runToEnd(setup, { instances: 2 });
  await harness.db.delete(rateLimits).where(like(rateLimits.key, "%:simulator:%"));
  const forged = {
    "x-internal-client-ip": `simulator:${run.id}`,
    "x-simulator-run": run.id,
    "x-forwarded-for": run.id,
  };
  for (let n = 0; n < 3; n++) {
    await harness.app.request("/v1/instance/challenge", { headers: forged });
  }
  expect(await harness.db.select().from(rateLimits).where(like(rateLimits.key, "%simulator%"))).toHaveLength(0);
  const ours = await harness.db.select().from(rateLimits).where(like(rateLimits.key, "instance:challenge:%"));
  expect(ours.map((row) => row.key)).toEqual(["instance:challenge:unknown"]);
});

test("server_down leaves every instance valid or in grace and nothing stays active", async () => {
  const setup = await licensed(5);
  const run = await runToEnd(setup, { scenario: "server_down", instances: 4 });
  expect(run.status).toBe("completed");
  expect(run.summary?.accepted).toBe(4);
  expect(Object.keys(run.summary?.states ?? {}).every((state) => state === "valid" || state === "grace")).toBe(true);
  expect(await openActivations(setup)).toHaveLength(0);
});

test("steady refreshes and sends heartbeats with the usage profile every round", async () => {
  const setup = await licensed(5);
  await makePlanEntitlement(setup.ctx, { plan: setup.plan, kind: "limit", key: "aaa_units", value: 5 });
  const run = await runToEnd(setup, { scenario: "steady", instances: 3, minutes: 2, usageProfile: "growing" });
  expect(run.status).toBe("completed");
  expect(run.summary).toMatchObject({ accepted: 3, rounds: 2, errors: {}, usageKey: "aaa_units" });
  expect(await openActivations(setup)).toHaveLength(0);
});

test("steady with offline-every skips the check-ins of those rounds", async () => {
  const setup = await licensed(5);
  const run = await runToEnd(setup, { scenario: "steady", instances: 2, minutes: 2, usageProfile: "offline-every:2" });
  expect(run.status).toBe("completed");
  expect(run.summary?.errors).toEqual({});
});

test("offline activates, refreshes and deactivates by file and the limit still applies", async () => {
  const setup = await licensed(2);
  const run = await runToEnd(setup, { scenario: "offline", instances: 3 });
  expect(run.status).toBe("completed");
  expect(run.summary).toMatchObject({ accepted: 2, rejected: 1, errors: { instance_limit_reached: 1 } });
  expect(await openActivations(setup)).toHaveLength(0);
});

test("only one run per vendor at a time, and a queued run can be cancelled", async () => {
  const setup = await licensed(2);
  const first = await start(setup);
  expect(first.status).toBe(201);
  expect(first.json).not.toHaveProperty("licenseKey");
  const second = await start(setup);
  expect(second.status).toBe(409);
  expect((second.json as { code: string }).code).toBe("simulator_run_active");
  const id = (first.json as { id: string }).id;
  const cancelled = await harness.request(principalOf(setup), "POST", `/v1/dev/simulator/runs/${id}/cancel`);
  expect(cancelled.status).toBe(200);
  expect((cancelled.json as { status: string }).status).toBe("cancelled");
  expect((await runOf(id)).licenseKeyEnc).toBeNull();
  const again = await harness.request(principalOf(setup), "POST", `/v1/dev/simulator/runs/${id}/cancel`);
  expect((again.json as { code: string }).code).toBe("simulator_run_finished");
  expect((await start(setup)).status).toBe(201);
});

test("a run cancelled while it runs deactivates its instances and ends as cancelled", async () => {
  const setup = await licensed(5);
  const created = await start(setup, { scenario: "steady", instances: 3, minutes: 3 });
  const id = (created.json as { id: string }).id;
  const [running] = await harness.db
    .update(simulatorRuns)
    .set({ status: "running", startedAt: harness.clock.now(), cancelRequestedAt: harness.clock.now() })
    .where(eq(simulatorRuns.id, id))
    .returning();
  expect(running).toBeDefined();
  if (running) {
    expect(await executeRun(harness.deps, host, running)).toBe("cancelled");
  }
  const run = await runOf(id);
  expect(run.summary).toMatchObject({ accepted: 3, rounds: 0, deactivated: 3 });
  expect(run.licenseKeyEnc).toBeNull();
  expect(await openActivations(setup)).toHaveLength(0);
});

test("the key must belong to the license and the caps come from the settings", async () => {
  const setup = await licensed(2);
  const wrong = await start(setup, { licenseKey: "mk_lic_test_not-the-key" });
  expect((wrong.json as { code: string }).code).toBe("invalid_license_key");
  const many = await start(setup, { instances: 1_000 });
  expect(many.status).toBe(400);
  expect(many.json).toMatchObject({ code: "invalid_request", setting: "instances" });
  const live = await harness.request(
    { vendorId: setup.scope.vendorId, mode: "live", resellerId: null },
    "POST",
    "/v1/dev/simulator/runs",
    { licenseId: setup.license.id, licenseKey: setup.licenseKey, scenario: "activate", instances: 1, minutes: 1 },
  );
  expect(live.status).toBe(409);
});

test("a stuck run is closed after its limit and its activations are released", async () => {
  const setup = await licensed(2);
  const created = await start(setup);
  const id = (created.json as { id: string }).id;
  await harness.db
    .update(simulatorRuns)
    .set({ status: "running", startedAt: harness.clock.now() })
    .where(eq(simulatorRuns.id, id));
  expect(await closeStaleRuns(harness.deps)).toBe(0);
  harness.clock.advance(SECONDS.hour * 1000);
  expect(await closeStaleRuns(harness.deps)).toBe(1);
  const row = await runOf(id);
  expect([row.status, row.summary?.failure, row.licenseKeyEnc]).toEqual(["failed", "interrupted", null]);
});
