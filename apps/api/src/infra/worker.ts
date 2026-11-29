import { JOBS } from "@marquekey/platform/jobs";
import type { Deps } from "./context.ts";
import { ownerUrl } from "./db.ts";
import { purgeIdempotencyKeys } from "./idempotency.ts";
import { type JobName, startScheduledTasks } from "./jobs.ts";
import { purgeRateLimits } from "./rate-limit.ts";
import { readSettings } from "./settings.ts";
import { discoverFeatureTasks, type FeatureTasks, type Tasks } from "./tasks.registry.ts";

const infraTasks = (deps: Deps): Tasks => ({
  "idempotency.purge": { run: () => purgeIdempotencyKeys(deps) },
  "rateLimits.purge": { run: () => purgeRateLimits(deps) },
});

export const SCHEDULED_JOBS = (Object.keys(JOBS) as JobName[]).filter((name) => JOBS[name].cron !== null);

export interface WorkerDeps {
  all: Deps;
  each: Deps;
}

export function workerTasks(deps: WorkerDeps, features: FeatureTasks[]): Tasks {
  const tasks: Tasks = {};
  for (const feature of [{ tasks: infraTasks }, ...features]) {
    const byVendors = { all: feature.tasks?.(deps.all) ?? {}, each: feature.tasks?.(deps.each) ?? {} };
    for (const name of Object.keys(byVendors.all) as JobName[]) {
      if (tasks[name]) {
        throw new Error(`the job ${name} has more than one task`);
      }
      tasks[name] = byVendors[JOBS[name]?.vendors ?? "all"][name];
    }
  }
  const missing = SCHEDULED_JOBS.filter((name) => !tasks[name]);
  const unscheduled = Object.keys(tasks).filter((name) => !SCHEDULED_JOBS.includes(name as JobName));
  if (missing.length > 0 || unscheduled.length > 0) {
    throw new Error(
      `jobs without a task: [${missing.join(", ")}]; tasks without a scheduled job: [${unscheduled.join(", ")}]`,
    );
  }
  return tasks;
}

export async function startWorker(deps: WorkerDeps) {
  const settings = await readSettings(deps.all.db, ["jobs.poolSize", "jobs.stopTimeoutSeconds"]);
  const features = await discoverFeatureTasks();
  const scheduled = await startScheduledTasks(ownerUrl(deps.all.config), deps.all.log, workerTasks(deps, features), {
    poolSize: settings["jobs.poolSize"],
    stopTimeoutSeconds: settings["jobs.stopTimeoutSeconds"],
  });
  const listeners = await Promise.all(
    features.flatMap((feature) => (feature.listen ? [feature.listen(deps.all)] : [])),
  );
  return {
    stop: async () => {
      await Promise.all(listeners.map((listener) => listener.stop()));
      await scheduled.stop();
    },
  };
}
