import type { Deps } from "../infra/context.ts";
import { expireListenSessions } from "./dev-listen.service.ts";

export const tasks = (deps: Deps) => ({
  "devListen.expire": { run: () => expireListenSessions(deps) },
});
