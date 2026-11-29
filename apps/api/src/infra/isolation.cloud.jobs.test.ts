import { afterAll, beforeAll, expect, test } from "bun:test";
import { createDb, type Db } from "@marquekey/db";
import { dataExports } from "@marquekey/db/cloud-data";
import { cloudPlans, vendorPlans } from "@marquekey/db/cloud-plans";
import { activeLicenseSnapshots } from "@marquekey/db/cloud-usage";
import { API_ROLE, enableRowLevelSecurity, runtimeRoleStatements, WORKER_ROLE } from "@marquekey/db/rls";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { vendors } from "@marquekey/db/vendors";
import { addDays } from "@marquekey/platform/time";
import { and, eq, isNull } from "drizzle-orm";
import { type BillingLab, openBillingLab } from "../cloud-billing/test/cloud-billing.lab.ts";
import { useDataBucket } from "../cloud-data/testing/cloud-data.bucket.ts";
import { keyPair } from "../cloud-data/testing/cloud-data.fixtures.ts";
import type { Deps } from "./context.ts";
import { createDeps } from "./deps.ts";
import type { JobName } from "./jobs.ts";
import type { Log } from "./logger.ts";
import { instanceSetting } from "./settings.ts";
import { discoverFeatureTasks } from "./tasks.registry.ts";
import { fixtureContextOf } from "./testing/fixtures.ts";
import { type TestPrincipal, useHarness } from "./testing.ts";
import { workerTasks } from "./worker.ts";

const harness = useHarness("isolation_cloud_jobs");
const bucket = useDataBucket(harness);
const pools: { close: () => Promise<void> }[] = [];
const failedLogs: string[] = [];
let lab: BillingLab;

function runtimeDeps(db: Db, rowLevelSecurity: boolean): Deps {
  const { now, dns, randomBytes, outbound, stripe, providers, mail, backups, exports, listen } = lab.deps;
  const log: Log = (event, fields) => {
    if (event.endsWith("_failed")) {
      failedLogs.push(`${event} ${JSON.stringify(fields)}`);
    }
  };
  const overrides = { now, dns, randomBytes, log, outbound, stripe, providers, mail, backups, exports, listen };
  return {
    ...createDeps(harness.config, db, { ...overrides, rowLevelSecurity, owner: harness.db }),
    artifacts: lab.deps.artifacts,
  };
}

beforeAll(async () => {
  for (const statement of runtimeRoleStatements(null)) {
    await harness.sql.unsafe(statement);
  }
  await enableRowLevelSecurity(harness.sql);
  lab = await openBillingLab(harness);
  await lab.insertKey();
});

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.close()));
});

async function planKeyOf(vendorId: string) {
  const [row] = await harness.db
    .select({ key: cloudPlans.key })
    .from(vendorPlans)
    .innerJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .where(eq(vendorPlans.vendorId, vendorId));
  return row?.key ?? null;
}

async function statusOf(vendorId: string) {
  const [row] = await harness.db.select({ status: vendors.status }).from(vendors).where(eq(vendors.id, vendorId));
  return row?.status ?? null;
}

async function vendorWithLicense(): Promise<TestPrincipal> {
  const owner = await lab.vendorOn();
  const ctx = fixtureContextOf(harness, "isolation-cloud-jobs", { vendorId: owner.vendorId, mode: "live" });
  const product = await makeProduct(ctx);
  const scoped = { ...ctx, tenant: { ...ctx.tenant, productId: product.id } };
  const license = await makeLicense(scoped, { plan: await makePlan(scoped), customer: await makeCustomer(scoped) });
  await makeActivation(scoped, { license, lastSeenAt: harness.clock.now() });
  return owner;
}

test("every registered job runs in the cloud profile with its runtime role and does the work of each vendor", async () => {
  expect(await instanceSetting(harness.db, "instance.profile")).toBe("cloud");
  const api = createDb(harness.config.DATABASE_URL, { max: 5, role: API_ROLE });
  const worker = createDb(harness.config.DATABASE_URL, { max: 2, role: WORKER_ROLE });
  pools.push(api, worker);

  const subscriber = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(subscriber, "starter");
  expect(await planKeyOf(subscriber.vendorId)).toBe("starter");
  const leaving = await lab.vendorOn();
  await harness.db
    .update(vendors)
    .set({ status: "deleting", deletionRequestedAt: addDays(harness.clock.now(), -400) })
    .where(eq(vendors.id, leaving.vendorId));
  harness.clock.advance(31 * 86_400_000);
  lab.fake.setStatus(subscriptionId, "canceled");
  const licensed = await vendorWithLicense();
  const exporter = await lab.vendorOn();
  const requested = await lab.client.request(exporter, "POST", "/v1/cloud/exports", {
    scope: "both",
    recipient: (await keyPair()).recipient,
  });
  expect(requested.status).toBe(201);

  const tasks = workerTasks(
    { all: runtimeDeps(worker.db, false), each: runtimeDeps(api.db, true) },
    await discoverFeatureTasks(),
  );
  const failures: string[] = [];
  const results: Partial<Record<JobName, unknown>> = {};
  for (const [name, task] of Object.entries(tasks) as [JobName, { run: () => Promise<unknown> }][]) {
    results[name] = await task.run().catch((error: unknown) => failures.push(`${name}: ${String(error)}`));
  }
  expect(failures).toEqual([]);
  expect(failedLogs).toEqual([]);
  expect(results["cloud.billing.sweep"]).toBe("swept");
  expect(results["cloud.activeLicenses.snapshot"]).toBeGreaterThan(0);
  expect(results["cloud.deletion.purge"]).toEqual({ purged: 1, pending: 0 });

  expect(await planKeyOf(subscriber.vendorId)).toBe("dev");
  const [snapshot] = await harness.db
    .select({ activeLicenses: activeLicenseSnapshots.activeLicenses })
    .from(activeLicenseSnapshots)
    .where(and(eq(activeLicenseSnapshots.vendorId, licensed.vendorId), isNull(activeLicenseSnapshots.productId)));
  expect(snapshot?.activeLicenses).toBe(1);
  expect(await statusOf(leaving.vendorId)).toBe("deleted");
  const [built] = await harness.db
    .select({ status: dataExports.status })
    .from(dataExports)
    .where(eq(dataExports.vendorId, exporter.vendorId));
  expect(built?.status).toBe("ready");
  expect(bucket.stored().some((key) => key.includes(exporter.vendorId))).toBe(true);
  expect(bucket.stored().some((key) => key.includes(leaving.vendorId))).toBe(false);
}, 180_000);
