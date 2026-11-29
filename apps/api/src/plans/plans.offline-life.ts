import { numericDate, secondsSince } from "@marquekey/platform/time";
import { offlineLifeSeconds } from "../enterprise/airgap-documents/airgap-documents.service.ts";
import { type Deps, type Principal, scopeOf } from "../infra/context.ts";
import { certificateReachOf } from "../trust/trust.renewal.ts";
import { currentSignerTerms } from "../trust/trust.sign.ts";
import { ownedPlan } from "./plans.service.ts";

export const OFFLINE_LIFE_BOUNDS = ["setting", "mdl", "certificate"] as const;
type OfflineLifeBound = (typeof OFFLINE_LIFE_BOUNDS)[number];

function boundOf(life: {
  requestedSeconds: number;
  allowed: number;
  mdl: number;
  effectiveSeconds: number;
}): OfflineLifeBound | null {
  const { requestedSeconds, allowed, mdl, effectiveSeconds } = life;
  if (effectiveSeconds === requestedSeconds) {
    return null;
  }
  if (effectiveSeconds === allowed) {
    return "setting";
  }
  return effectiveSeconds === mdl ? "mdl" : "certificate";
}

export async function planOfflineLife(deps: Deps, principal: Principal, id: string) {
  const plan = await ownedPlan(deps.db, principal, id);
  const requestedSeconds = plan.offlineDocumentSeconds ?? plan.documentSeconds;
  const allowed = await offlineLifeSeconds(deps, plan.vendorId, requestedSeconds);
  const scope = scopeOf(plan);
  const terms = await currentSignerTerms(deps.db, scope, plan.resellerId);
  if (!terms) {
    return {
      requestedSeconds,
      effectiveSeconds: allowed,
      boundedBy: allowed < requestedSeconds ? ("setting" as const) : null,
      renewsCertificate: false,
      certificateExpiresAt: null,
    };
  }
  const now = deps.now();
  const signable = Math.min(allowed, terms.ceiling.mdl);
  const certificateSeconds = Math.floor(secondsSince(now, terms.exp));
  const reach = plan.resellerId === null ? await certificateReachOf(deps.db, scope, now) : null;
  const passesCertificate = signable > certificateSeconds;
  const renewsCertificate = passesCertificate && reach !== null && reach >= numericDate(now) + signable;
  const effectiveSeconds = passesCertificate && !renewsCertificate ? certificateSeconds : signable;
  return {
    requestedSeconds,
    effectiveSeconds,
    boundedBy: boundOf({ requestedSeconds, allowed, mdl: terms.ceiling.mdl, effectiveSeconds }),
    renewsCertificate,
    certificateExpiresAt: terms.exp.toISOString(),
  };
}
