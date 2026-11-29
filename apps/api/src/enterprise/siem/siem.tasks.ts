import type { Deps } from "../../infra/context.ts";
import { sweepSiem } from "./siem.deliver.ts";

export const tasks = (deps: Deps) => ({
  "siem.deliver": { run: () => sweepSiem(deps) },
});
