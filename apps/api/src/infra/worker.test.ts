import { expect, test } from "bun:test";
import { JOBS } from "@marquekey/platform/jobs";
import type { Deps } from "./context.ts";
import { discoverFeatureTasks } from "./tasks.registry.ts";
import { SCHEDULED_JOBS, workerTasks } from "./worker.ts";

const deps = { all: {} as Deps, each: {} as Deps };
const run = async () => undefined;

test("every scheduled job of the catalog has exactly one task and every task has a scheduled job", async () => {
  const tasks = workerTasks(deps, await discoverFeatureTasks());
  expect(Object.keys(tasks).sort()).toEqual([...SCHEDULED_JOBS].sort());
});

test("the worker refuses a scheduled job without a task, a task without a job and a job with two tasks", async () => {
  const features = await discoverFeatureTasks();
  const withoutEvents = features.filter(
    (feature) => !Object.hasOwn(feature.tasks?.(deps.all) ?? {}, "partitions.ensure"),
  );
  expect(() => workerTasks(deps, withoutEvents)).toThrow("partitions.ensure");
  expect(() => workerTasks(deps, [...features, { tasks: () => ({ "emails.send": { run } }) }])).toThrow("emails.send");
  expect(() => workerTasks(deps, [...features, { tasks: () => ({ "events.purge": { run } }) }])).toThrow(
    "more than one task",
  );
});

test("only the jobs that read the rows of every vendor get the deps of marquekey_worker", async () => {
  const given = new Map<string, Deps>();
  const recorder = {
    tasks: (of: Deps) =>
      Object.fromEntries(
        SCHEDULED_JOBS.filter((name) => name !== "idempotency.purge" && name !== "rateLimits.purge").map((name) => [
          name,
          {
            run: async () => {
              given.set(name, of);
            },
          },
        ]),
      ),
  };
  const tasks = workerTasks(deps, [recorder]);
  await Promise.all(Object.keys(recorder.tasks(deps.all)).map((name) => tasks[name as keyof typeof tasks]?.run()));
  for (const name of given.keys()) {
    expect(given.get(name)).toBe(JOBS[name as keyof typeof JOBS].vendors === "each" ? deps.each : deps.all);
  }
  expect(given.size).toBe(SCHEDULED_JOBS.length - 2);
  expect(SCHEDULED_JOBS.filter((name) => JOBS[name].vendors === "each").sort()).toEqual([
    "cloud.activeLicenses.snapshot",
    "cloud.billing.sweep",
    "cloud.deletion.purge",
    "dataExports.tick",
  ]);
});
