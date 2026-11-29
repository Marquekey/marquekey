import type { Deps } from "../infra/context.ts";
import { refreshOnSchedule } from "./license.service.ts";

export const tasks = (deps: Deps) => ({ "license.refresh": { run: () => refreshOnSchedule(deps) } });
