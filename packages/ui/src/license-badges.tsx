import { Trans } from "@lingui/react/macro";
import { Badge } from "./badge.tsx";
import { formatDate } from "./format.ts";
import { type LicenseStateInput, licenseState } from "./license-state.ts";

interface RenewalInput extends LicenseStateInput {
  subscription: { status: string; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean } | null;
}

export function StatusBadge({ license }: { license: LicenseStateInput }) {
  const state = licenseState(license);
  if (state === "suspended") {
    return (
      <Badge tone="warning" hasGlyph>
        <Trans>Suspended</Trans>
      </Badge>
    );
  }
  if (state === "revoked") {
    return (
      <Badge tone="destructive" hasGlyph>
        <Trans>Revoked</Trans>
      </Badge>
    );
  }
  if (state === "expired") {
    return (
      <Badge tone="destructive" hasGlyph>
        <Trans>Expired</Trans>
      </Badge>
    );
  }
  return (
    <Badge tone="success" hasGlyph>
      <Trans>Active</Trans>
    </Badge>
  );
}

export function Renewal({ license }: { license: RenewalInput }) {
  const subscription = license.subscription;
  const end = subscription?.currentPeriodEnd;
  if (subscription && end && subscription.status !== "canceled") {
    return subscription.cancelAtPeriodEnd ? (
      <Trans>Ends on {formatDate(end)}</Trans>
    ) : (
      <Trans>Renews on {formatDate(end)}</Trans>
    );
  }
  if (license.term === "perpetual") {
    return <Trans>Perpetual license</Trans>;
  }
  if (license.contractEndsAt) {
    return licenseState(license) === "expired" ? (
      <Trans>Expired on {formatDate(license.contractEndsAt)}</Trans>
    ) : (
      <Trans>Valid until {formatDate(license.contractEndsAt)}</Trans>
    );
  }
  return <Trans>No expiry date</Trans>;
}
