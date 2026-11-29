import type { Deps } from "../infra/context.ts";
import { sweepSubscriptions } from "./cloud-billing.sweep.ts";

export const tasks = (deps: Deps) => ({
  "cloud.billing.sweep": { run: () => sweepSubscriptions(deps) },
});
