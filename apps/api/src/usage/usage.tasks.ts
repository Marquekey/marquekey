import type { Deps } from "../infra/context.ts";
import { openDuePeriods, rollupUsagePeriods, tickUsagePeriods } from "./usage.jobs.ts";
import { compactUsageReports } from "./usage.retention.ts";

export const tasks = (deps: Deps) => ({
  "usage.compact": { run: () => compactUsageReports(deps) },
  "usage.periods.open": { run: () => openDuePeriods(deps) },
  "usage.periods.rollup": { run: () => rollupUsagePeriods(deps) },
  "usage.periods.tick": { run: () => tickUsagePeriods(deps) },
});
