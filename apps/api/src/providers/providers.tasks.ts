import type { Deps } from "../infra/context.ts";
import { sweepProviders } from "./providers.sync.ts";

export const tasks = (deps: Deps) => ({
  "providers.sweep": { run: () => sweepProviders(deps) },
});
