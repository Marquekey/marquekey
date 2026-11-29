import type { Deps } from "../infra/context.ts";
import { purgeCliLogins } from "./cli.login.ts";

export const tasks = (deps: Deps) => ({ "cliLogins.purge": { run: () => purgeCliLogins(deps) } });
