import type { Deps } from "../infra/context.ts";
import { maintainRequestLogs } from "./request-logs.service.ts";

export const tasks = (deps: Deps) => ({ "requestLogs.maintain": { run: () => maintainRequestLogs(deps) } });
