import { useLingui } from "@lingui/react/macro";

export function useAnomalyLabel() {
  const { t } = useLingui();
  return (kind: string) =>
    ({
      drop_then_rise: t`Dropped and came back`,
      counter_stale: t`Stopped sending the counter`,
      below_floor: t`Below the floor of its limit`,
      epoch_conflict: t`Two copies of one instance`,
      meter_item_missing: t`The meter is missing from the subscription`,
      skipped: t`Not billed`,
      invoice_payment_failed: t`Usage invoice not paid`,
      invoice_refunded: t`Usage invoice refunded`,
      invoice_disputed: t`Usage invoice disputed`,
    })[kind] ?? kind;
}
