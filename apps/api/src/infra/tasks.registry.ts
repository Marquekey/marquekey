import type { Deps } from "./context.ts";
import { discoverModules } from "./discovery.ts";
import type { JobName, ScheduledTask } from "./jobs.ts";

export type Tasks = Partial<Record<JobName, ScheduledTask>>;
export type Listener = { stop: () => Promise<void> };

export interface FeatureTasks {
  tasks?: (deps: Deps) => Tasks;
  listen?: (deps: Deps) => Promise<Listener>;
}

const SOURCE_ROOT = new URL("../", import.meta.url);

export async function discoverFeatureTasks(root: URL = SOURCE_ROOT): Promise<FeatureTasks[]> {
  const modules = await discoverModules(root, ".tasks.ts");
  return modules.map(({ file, exports }) => {
    const { tasks, listen } = exports;
    if (
      (tasks !== undefined && typeof tasks !== "function") ||
      (listen !== undefined && typeof listen !== "function")
    ) {
      throw new Error(`${file} must export tasks and listen as functions`);
    }
    return { tasks: tasks as FeatureTasks["tasks"], listen: listen as FeatureTasks["listen"] };
  });
}
