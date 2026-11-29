import type { Deps } from "../infra/context.ts";
import { expireSwitchedOffSessions } from "./orders.sessions.ts";

export const tasks = (deps: Deps) => ({
  "orders.expireSwitchedOffSessions": { run: () => expireSwitchedOffSessions(deps) },
});
