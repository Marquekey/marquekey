import type { Deps } from "../infra/context.ts";
import { purgeActivationIps, purgeInstanceChallenges } from "./activations.service.ts";

export const tasks = (deps: Deps) => ({
  "activations.ipPurge": { run: () => purgeActivationIps(deps) },
  "challenges.purge": { run: () => purgeInstanceChallenges(deps) },
});
