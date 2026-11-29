import type { Deps } from "../infra/context.ts";
import { syncAllExchanges } from "./reseller-exchange.service.ts";

export const tasks = (deps: Deps) => ({ "resellerExchange.sync": { run: () => syncAllExchanges(deps) } });
