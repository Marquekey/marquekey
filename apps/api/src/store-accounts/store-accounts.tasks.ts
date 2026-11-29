import type { Deps } from "../infra/context.ts";
import { purgeStoreSessions } from "./store-accounts.service.ts";

export const tasks = (deps: Deps) => ({ "storeSessions.purge": { run: () => purgeStoreSessions(deps) } });
