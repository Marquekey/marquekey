import type { Deps } from "../../infra/context.ts";
import { checkDistributionCertificates } from "./distribution.renewal.ts";

export const tasks = (deps: Deps) => ({
  "distribution.certificateCheck": { run: () => checkDistributionCertificates(deps) },
});
