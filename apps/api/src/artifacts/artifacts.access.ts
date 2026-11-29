import type { ArtifactAccess, ArtifactLicenseState } from "@marquekey/db/artifacts";
import { addSeconds } from "@marquekey/platform/time";

export type { ArtifactAccess, ArtifactLicenseState };

export const DEFAULT_ACCESS: ArtifactAccess = {
  states: ["valid", "grace"],
  plans: [],
  features: [],
  public: false,
  includeTrials: false,
};

export interface LicenseFacts {
  status: "active" | "suspended" | "revoked";
  term: "fixed" | "subscription" | "perpetual" | "trial";
  contractEndsAt: Date | null;
  graceSeconds: number;
  planId: string;
  features: readonly string[];
}

export interface ReleaseFacts {
  publishedAt: Date | null;
}

export type MissingRule = "license" | "standing" | "state" | "plan" | "feature" | "trial" | "published_before";

export type AccessDecision = { allowed: true } | { allowed: false; missing: MissingRule };

export function stateOf(license: LicenseFacts, now: Date): ArtifactLicenseState | "never" {
  if (license.status !== "active") {
    return "never";
  }
  const endsAt = license.contractEndsAt;
  if (endsAt === null || now < endsAt) {
    return "valid";
  }
  return now < addSeconds(endsAt, license.graceSeconds) ? "grace" : "expired";
}

export function evaluateAccess(
  rule: ArtifactAccess,
  license: LicenseFacts | null,
  release: ReleaseFacts,
  now: Date,
): AccessDecision {
  if (rule.public) {
    return { allowed: true };
  }
  if (license === null) {
    return { allowed: false, missing: "license" };
  }
  const state = stateOf(license, now);
  if (state === "never") {
    return { allowed: false, missing: "standing" };
  }
  if (!rule.states.includes(state)) {
    return { allowed: false, missing: "state" };
  }
  if (state === "expired" && rule.publishedBefore === "contract_end") {
    const endsAt = license.contractEndsAt;
    if (endsAt === null || release.publishedAt === null || release.publishedAt > endsAt) {
      return { allowed: false, missing: "published_before" };
    }
  }
  if (license.term === "trial" && !rule.includeTrials) {
    return { allowed: false, missing: "trial" };
  }
  if (rule.plans.length > 0 && !rule.plans.includes(license.planId)) {
    return { allowed: false, missing: "plan" };
  }
  if (rule.features.length > 0 && !rule.features.some((feature) => license.features.includes(feature))) {
    return { allowed: false, missing: "feature" };
  }
  return { allowed: true };
}
