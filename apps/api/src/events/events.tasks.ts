import type { Deps } from "../infra/context.ts";
import { ensureEventPartitions, purgeExpiredEvents } from "./events.service.ts";

export const tasks = (deps: Deps) => ({
  "events.purge": { run: () => purgeExpiredEvents(deps) },
  "partitions.ensure": { run: () => ensureEventPartitions(deps) },
});
