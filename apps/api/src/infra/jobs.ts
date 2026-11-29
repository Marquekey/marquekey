import { jobsDatabase } from "@marquekey/db/client";
import { JOBS } from "@marquekey/platform/jobs";
import { PgBoss } from "pg-boss";
import { failureOf } from "./errors.ts";
import type { Log } from "./logger.ts";

export type JobName = keyof typeof JOBS;

export interface ScheduledTask {
  run: () => Promise<unknown>;
}

export function cronOf(name: JobName): string {
  const cron = JOBS[name].cron;
  if (cron === null) {
    throw new Error(`the job ${name} has no cron in the catalog`);
  }
  return cron;
}

export function jobHandler(name: JobName, task: ScheduledTask, log: Log) {
  return async (jobs: readonly { id: string }[]) => {
    try {
      await task.run();
    } catch (error) {
      log(`${name}.failed`, { jobId: jobs[0]?.id ?? null, ...failureOf(error) });
      throw error;
    }
  };
}

export async function startScheduledTasks(
  databaseUrl: string,
  log: Log,
  tasks: Partial<Record<JobName, ScheduledTask>>,
  options: { poolSize: number; stopTimeoutSeconds: number },
) {
  const external = jobsDatabase(databaseUrl, options.poolSize);
  const boss = new PgBoss(
    external
      ? { db: external.db, schema: "pgboss" }
      : { connectionString: databaseUrl, schema: "pgboss", max: options.poolSize },
  );
  boss.on("error", (error) => log("jobs.boss_failed", { error: String(error) }));
  await boss.start();
  for (const [name, task] of Object.entries(tasks) as [JobName, ScheduledTask][]) {
    await boss.createQueue(name, { policy: "stately" });
    await boss.schedule(name, cronOf(name), null, { tz: "UTC" });
    await boss.work(name, jobHandler(name, task, log));
  }
  return {
    stop: async () => {
      await boss.stop({ graceful: true, timeout: options.stopTimeoutSeconds * 1000 });
      await external?.close();
    },
  };
}
