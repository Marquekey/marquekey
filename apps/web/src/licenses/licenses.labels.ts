import { useLingui } from "@lingui/react/macro";
import type { License, LicenseStatus } from "./licenses.queries.ts";

export const STATUS_TONE = { active: "success", suspended: "warning", revoked: "destructive" } as const;

export function useStatusLabels(): Record<LicenseStatus, string> {
  const { t } = useLingui();
  return { active: t`Active`, suspended: t`Suspended`, revoked: t`Revoked` };
}

export function useReasonLabels(): Record<NonNullable<License["suspensionReason"]>, string> {
  const { t } = useLingui();
  return { manual: t`By you`, dispute: t`Payment dispute`, dunning: t`Unpaid`, refund: t`Refunded` };
}
