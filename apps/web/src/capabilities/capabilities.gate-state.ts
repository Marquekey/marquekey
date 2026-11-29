import type { EnterpriseLockAudience } from "@marquekey/ui/enterprise-lock.tsx";
import type { CapabilityState, LicenseState } from "./capabilities.queries.ts";

export type GateView = "open" | "hidden" | "overlay" | "overlay_manage" | "readonly";

export function gateView({
  state,
  hasData,
  isManaging,
}: {
  state: CapabilityState | undefined;
  hasData: boolean;
  isManaging: boolean;
}): GateView {
  if (!state) {
    return "hidden";
  }
  if (state.status === "enabled") {
    return "open";
  }
  if (!hasData) {
    return "overlay";
  }
  return isManaging ? "readonly" : "overlay_manage";
}

export function lockAudience({
  isOperator,
  licenseState,
}: {
  isOperator: boolean;
  licenseState: LicenseState;
}): EnterpriseLockAudience {
  if (!isOperator) {
    return "ask_owner";
  }
  if (licenseState === "unlicensed" || licenseState === "poc") {
    return "add_license";
  }
  return licenseState === "expired" ? "expired" : "missing_feature";
}
