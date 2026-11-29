export interface LicenseStateInput {
  status: "active" | "suspended" | "revoked";
  term: "fixed" | "subscription" | "perpetual" | "trial";
  contractEndsAt: string | null;
}

export type LicenseState = "active" | "expired" | "suspended" | "revoked";

export function licenseState(license: LicenseStateInput, now = Date.now()): LicenseState {
  if (license.status !== "active") {
    return license.status;
  }
  if (license.term !== "perpetual" && license.contractEndsAt && new Date(license.contractEndsAt).getTime() < now) {
    return "expired";
  }
  return "active";
}
