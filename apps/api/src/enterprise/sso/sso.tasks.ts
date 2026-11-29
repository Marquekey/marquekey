import type { Deps } from "../../infra/context.ts";
import { purgeSsoRequests } from "./sso.login.ts";

export const tasks = (deps: Deps) => ({
  "sso.requestsPurge": { run: () => purgeSsoRequests(deps) },
});
