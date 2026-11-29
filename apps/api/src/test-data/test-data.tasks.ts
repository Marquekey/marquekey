import type { Deps } from "../infra/context.ts";
import { runTestDataPurges } from "./test-data.service.ts";

export const tasks = (deps: Deps) => ({ "testData.purge": { run: () => runTestDataPurges(deps) } });
