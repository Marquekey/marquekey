import type { PortalLicense } from "../infra/types.ts";

const LIVE_SUBSCRIPTION = new Set(["active", "trialing", "past_due", "unpaid"]);

export { licenseState } from "@marquekey/ui/license-state.ts";

export function hasLiveSubscription(license: PortalLicense): boolean {
  return license.subscription !== null && LIVE_SUBSCRIPTION.has(license.subscription.status);
}

export function paymentFailure(license: PortalLicense): string | null {
  return license.subscription?.lastPaymentError ?? license.supportSubscription?.lastPaymentError ?? null;
}
