import { singleConnection } from "@marquekey/db/client";
import { createApp } from "../app.ts";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { type RunHost, runQueuedSimulations } from "./simulator.run.ts";
import { SIMULATOR_CHANNEL } from "./simulator.service.ts";

const hosts = new WeakMap<Deps, RunHost>();

function hostOf(deps: Deps): RunHost {
  const known = hosts.get(deps);
  if (known) {
    return known;
  }
  let app: ReturnType<typeof createApp> | null = null;
  const host: RunHost = {
    forward: (request, runId) => {
      app ??= createApp(deps);
      return Promise.resolve(app.fetch(request, { simulatorRun: runId }));
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  hosts.set(deps, host);
  return host;
}

export const tasks = (deps: Deps) => {
  const host = hostOf(deps);
  return { "simulator.run": { run: () => runQueuedSimulations(deps, host) } };
};

export async function listen(deps: Deps) {
  const connection = singleConnection(deps.config.DATABASE_URL);
  const host = hostOf(deps);
  let running: Promise<unknown> = Promise.resolve();
  let isQueued = false;
  const kick = () => {
    if (isQueued) {
      return;
    }
    isQueued = true;
    running = running.then(async () => {
      isQueued = false;
      await runQueuedSimulations(deps, host).catch((error: unknown) =>
        deps.log("simulator.run_failed", failureOf(error)),
      );
    });
  };
  const subscription = await connection.listen(SIMULATOR_CHANNEL, kick);
  return {
    stop: async () => {
      await subscription.unlisten();
      await running;
      await connection.end();
    },
  };
}
