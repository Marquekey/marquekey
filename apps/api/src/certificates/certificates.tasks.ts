import type { Deps } from "../infra/context.ts";
import { issueDueCertificates } from "./certificates.issue.ts";

export const tasks = (deps: Deps) => ({ "certificates.issue": { run: () => issueDueCertificates(deps) } });
