import type { Deps } from "../../infra/context.ts";
import { expireFloatingLeases } from "./floating.service.ts";

export const tasks = (deps: Deps) => ({
  "floating.expire": { run: () => expireFloatingLeases(deps) },
});
