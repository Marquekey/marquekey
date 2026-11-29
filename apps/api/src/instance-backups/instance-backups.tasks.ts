import type { Deps } from "../infra/context.ts";
import { runBackupTick } from "./instance-backups.run.ts";

export const tasks = (deps: Deps) => ({ "backups.tick": { run: () => runBackupTick(deps) } });
