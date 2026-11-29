import type { Deps } from "../infra/context.ts";
import { recheckBrandDomains } from "./brand-domains.service.ts";

export const tasks = (deps: Deps) => ({ "brandDomains.recheck": { run: () => recheckBrandDomains(deps) } });
