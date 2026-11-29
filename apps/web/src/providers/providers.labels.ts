import { useLingui } from "@lingui/react/macro";
import type { Interval, PaymentProvider } from "./providers.queries.ts";

export type Tone = "success" | "warning" | "destructive" | "neutral";

export const STATUS_TONES: Record<PaymentProvider["status"], Tone> = {
  active: "success",
  error: "warning",
  revoked: "destructive",
  deleted: "neutral",
};

export function useProviderLabels() {
  const { t } = useLingui();
  return {
    status: {
      active: t`Connected`,
      error: t`Not working`,
      revoked: t`Access revoked`,
      deleted: t`Disconnected`,
    } satisfies Record<PaymentProvider["status"], string>,
    environment: { sandbox: t`Sandbox`, production: t`Production` } satisfies Record<
      PaymentProvider["environment"],
      string
    >,
    interval: {
      P1M: t`Monthly`,
      P3M: t`Every 3 months`,
      P6M: t`Every 6 months`,
      P1Y: t`Yearly`,
    } satisfies Record<Interval, string>,
  };
}
