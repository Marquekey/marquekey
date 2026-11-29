import type { Deps } from "../../infra/context.ts";
import { generateEmissionReports, warnMissingEmissionReports } from "./emission-reports.jobs.ts";

export const tasks = (deps: Deps) => ({
  "emission.generate": { run: () => generateEmissionReports(deps) },
  "resellers.reportDue": { run: () => warnMissingEmissionReports(deps) },
});
