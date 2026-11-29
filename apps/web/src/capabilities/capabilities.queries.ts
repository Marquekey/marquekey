import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

export type LicenseState = "poc" | "valid" | "grace" | "expired" | "unlicensed";

export type Capability =
  | "instance.ha"
  | "products.environments"
  | "licenses.floating"
  | "activations.airgapped"
  | "trust.rotation"
  | "trust.kms"
  | "brands.multiple"
  | "resellers.issuers"
  | "resellers.brands"
  | "resellers.reports"
  | "reports.advanced"
  | "events.siem"
  | "audit.advanced"
  | "auth.sso"
  | "auth.productRoles"
  | "usage.metering"
  | "data.portability"
  | "billing.stripePanel"
  | "store.providers"
  | "distribution.artifacts";

export interface CapabilityState {
  capability: Capability;
  tier: "enterprise" | "cloud";
  scope: "instance" | "vendor";
  status: "enabled" | "locked";
  limitKey: string | null;
  limit: number | null;
}

export interface CapabilityStatuses {
  state: LicenseState;
  upgradeUrl: string;
  notice?: { kind: "expiring" | "grace"; endsAt: string } | null;
  items: CapabilityState[];
}

export const CAPABILITIES_KEY = ["capabilities"] as const;

export const capabilitiesQuery = queryOptions({
  queryKey: CAPABILITIES_KEY,
  queryFn: () => api<CapabilityStatuses>("GET", "/v1/capabilities"),
  staleTime: 60_000,
});
