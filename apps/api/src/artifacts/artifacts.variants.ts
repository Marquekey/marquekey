import type { CapabilityGate } from "../capabilities/capabilities.service.ts";

export function variantOf(gate: Pick<CapabilityGate, "status">, license: { resellerId: string | null }) {
  if (license.resellerId === null) {
    return null;
  }
  return gate.status("resellers.issuers") === "enabled" ? license.resellerId : null;
}
