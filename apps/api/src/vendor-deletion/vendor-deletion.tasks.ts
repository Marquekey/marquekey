import type { Deps } from "../infra/context.ts";
import { runVendorPurges } from "./vendor-deletion.erase.ts";

export const tasks = (deps: Deps) => ({ "cloud.deletion.purge": { run: () => runVendorPurges(deps) } });
