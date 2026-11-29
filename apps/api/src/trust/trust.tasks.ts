import type { Deps } from "../infra/context.ts";
import { renewDueCertificates } from "./trust.renewal.ts";

export const tasks = (deps: Deps) => ({ "issuer.certificateCheck": { run: () => renewDueCertificates(deps) } });
