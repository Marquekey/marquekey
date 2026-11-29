import type { BaseDeps } from "../infra/context.ts";
import { snapshotActiveLicenses } from "./cloud-plans.snapshot.ts";

export const tasks = (deps: BaseDeps) => ({
  "cloud.activeLicenses.snapshot": { run: () => snapshotActiveLicenses(deps) },
});
