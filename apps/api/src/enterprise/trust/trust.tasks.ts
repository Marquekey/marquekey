import type { Deps } from "../../infra/context.ts";
import { recordAdoptionReached } from "./trust.adoption.ts";

export const tasks = (deps: Deps) => ({ "trust.adoptionCheck": { run: () => recordAdoptionReached(deps) } });
