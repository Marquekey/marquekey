import { useLingui } from "@lingui/react/macro";
import type { SubscriptionStatus } from "./subscriptions.queries.ts";

export const STATUS_TONE = {
  incomplete: "neutral",
  incomplete_expired: "neutral",
  trialing: "neutral",
  active: "success",
  past_due: "warning",
  canceled: "neutral",
  unpaid: "destructive",
  paused: "warning",
} as const satisfies Record<SubscriptionStatus, string>;

export function useStatusLabels(): Record<SubscriptionStatus, string> {
  const { t } = useLingui();
  return {
    incomplete: t`Incomplete`,
    incomplete_expired: t`Expired`,
    trialing: t`Trialing`,
    active: t`Active`,
    past_due: t`Past due`,
    canceled: t`Canceled`,
    unpaid: t`Unpaid`,
    paused: t`Paused`,
  };
}
