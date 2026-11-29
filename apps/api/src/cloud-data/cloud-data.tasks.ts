import type { Deps } from "../infra/context.ts";
import { runExportTick } from "./cloud-data.export.ts";

export const tasks = (deps: Deps) => ({ "dataExports.tick": { run: () => runExportTick(deps) } });
