import { queryOptions } from "@tanstack/react-query";
import type { LicenseState } from "../capabilities/capabilities.queries.ts";
import { api } from "../infra/api.ts";

export interface MarquekeyLicense {
  state: LicenseState;
  reason: string | null;
  serverStatus: string | null;
  license: {
    id: string;
    plan: string | null;
    customer: string | null;
    issuedAt: string;
    expiresAt: string;
    graceUntil: string;
    features: string[];
    limits: Record<string, number>;
  } | null;
  upgradeUrl: string;
}

export interface OfflineRequest {
  kind: "activation" | "refresh";
  request: string;
}

export const MARQUEKEY_LICENSE_KEY = ["marquekey-license"] as const;

export const marquekeyLicenseQuery = queryOptions({
  queryKey: MARQUEKEY_LICENSE_KEY,
  queryFn: () => api<MarquekeyLicense>("GET", "/v1/marquekey-license"),
});

export function isActive(state: LicenseState | undefined): boolean {
  return state === "valid" || state === "grace";
}
