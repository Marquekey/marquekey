import type { Deps } from "../../infra/context.ts";
import { closeEndedRenewals, renewRequestedCertificates } from "./resellers.plans.ts";
import { checkResellerCertificates } from "./resellers.renewal.ts";

export const tasks = (deps: Deps) => ({
  "resellers.certificateCheck": { run: () => checkResellerCertificates(deps) },
  "resellers.certificateRenew": { run: () => renewRequestedCertificates(deps) },
  "resellers.closeRenewals": { run: () => closeEndedRenewals(deps) },
});
