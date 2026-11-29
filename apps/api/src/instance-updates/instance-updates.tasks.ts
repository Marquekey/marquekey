import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import { runUpdateCheck } from "./instance-updates.check.ts";
import { syncUpdateStatus } from "./instance-updates.service.ts";

export const tasks = (deps: Deps) => ({ "updates.check": { run: () => runUpdateCheck(deps) } });

export async function listen(deps: Deps) {
  let seconds = await instanceSetting(deps.db, "updates.statusPollSeconds");
  let timer: ReturnType<typeof setTimeout> | null = null;
  let isStopped = false;
  let running: Promise<void> = Promise.resolve();
  let isStarting = true;
  const tick = async () => {
    try {
      await syncUpdateStatus(deps, { onlyWhenOpen: !isStarting });
      isStarting = false;
      seconds = await instanceSetting(deps.db, "updates.statusPollSeconds");
    } catch (error) {
      deps.log("updates.sync.failed", failureOf(error));
    }
    if (isStopped) {
      return;
    }
    timer = setTimeout(() => {
      running = tick();
    }, seconds * 1000);
  };
  running = tick();
  return {
    stop: async () => {
      isStopped = true;
      if (timer) {
        clearTimeout(timer);
      }
      await running;
    },
  };
}
