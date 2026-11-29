import type { Deps } from "../../infra/context.ts";
import { runChain } from "./audit.chain.ts";
import { runExports } from "./audit.exports.ts";

export const tasks = (deps: Deps) => ({
  "audit.exports": { run: () => runExports(deps) },
  "audit.chain": { run: () => runChain(deps) },
});
