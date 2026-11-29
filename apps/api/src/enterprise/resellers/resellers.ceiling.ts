import { ANY_FEATURE } from "@marquekey/format/schemas";
import { type PlanEntitlementRow, type PlanRow, planTermsOf } from "../../plans/plans.service.ts";
import type { ResellerCeilingInput } from "./resellers.schemas.ts";

export function ceilingOfPlan(
  plan: Pick<PlanRow, "maxActivations" | "documentSeconds">,
  entitlements: readonly PlanEntitlementRow[],
): ResellerCeilingInput {
  const terms = planTermsOf(entitlements);
  return {
    features: terms.wildcard ? [ANY_FEATURE] : terms.features,
    limits: terms.limits,
    mdl: plan.documentSeconds,
    mac: plan.maxActivations,
  };
}
