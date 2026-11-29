import type { Deps } from "../../infra/context.ts";
import { runDekRotation } from "./kek/kek.rotate.ts";

export const tasks = (deps: Deps) => ({ "cloud.dek.rotate": { run: () => runDekRotation(deps) } });
