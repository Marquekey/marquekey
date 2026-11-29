import type { BaseDeps } from "../infra/context.ts";
import { purgeUnverifiedAccounts } from "./cloud-signup.service.ts";

export const tasks = (deps: BaseDeps) => ({
  "signup.purgeUnverified": { run: () => purgeUnverifiedAccounts(deps) },
});
