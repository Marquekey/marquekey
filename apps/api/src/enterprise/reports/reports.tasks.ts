import type { Deps } from "../../infra/context.ts";
import { runReports } from "./reports.runs.ts";

export const tasks = (deps: Deps) => ({
  "reports.advanced": { run: () => runReports(deps) },
});
