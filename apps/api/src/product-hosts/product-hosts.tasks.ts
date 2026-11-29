import type { Deps } from "../infra/context.ts";
import { recheckProductHosts } from "./product-hosts.service.ts";

export const tasks = (deps: Deps) => ({ "productHosts.recheck": { run: () => recheckProductHosts(deps) } });
