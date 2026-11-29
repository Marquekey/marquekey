import { Trans, useLingui } from "@lingui/react/macro";
import { cn } from "@marquekey/ui/class-names.ts";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatNumber } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import type { UseQueryResult } from "@tanstack/react-query";
import { formatMoney } from "../infra/money.ts";
import type { Billing, StoreCatalog, StoreQuote } from "../infra/types.ts";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

export function QuoteSummary({
  quote,
  catalog,
  planName,
  instances,
  billing,
  isResale,
  hasSelection,
}: {
  quote: UseQueryResult<StoreQuote>;
  catalog: StoreCatalog;
  planName: string;
  instances: number;
  billing: Billing | null;
  isResale: boolean;
  hasSelection: boolean;
}) {
  const { t } = useLingui();
  if (!hasSelection) {
    return null;
  }
  if (quote.isError) {
    return <FormError error={quote.error} />;
  }
  if (!quote.data) {
    return <LoadingOrError error={null} />;
  }
  const data = quote.data;
  const months = catalog.intervals.find((entry) => entry.interval === billing)?.months ?? 1;
  const perMonth = formatMoney(data.perInstance ?? 0, catalog.currency);
  const subscriptionUnit = isResale ? t`${perMonth} per month` : t`${perMonth} per instance, per month`;
  const unit =
    data.kind === "subscription" ? subscriptionUnit : formatMoney(data.onceAmount ?? data.amount, catalog.currency);
  return (
    <dl className="flex flex-col gap-2 text-sm">
      <Row label={planName}>{unit}</Row>
      {!isResale && <Row label={t`Instances`}>{formatNumber(instances)}</Row>}
      {data.kind === "subscription" && (data.supportPerMonth ?? 0) > 0 && (
        <Row label={t`Support`}>{t`${formatMoney(data.supportPerMonth ?? 0, catalog.currency)} per month`}</Row>
      )}
      <div className={cn("flex items-baseline justify-between gap-3 border-t pt-3", quote.isFetching && "opacity-60")}>
        <dt className="font-medium">
          <Trans>Total today</Trans>
        </dt>
        <dd className="font-semibold text-2xl tabular-nums tracking-[-0.02em]" aria-live="polite">
          {formatMoney(data.amount, catalog.currency)}
        </dd>
      </div>
      {data.kind === "subscription" && (
        <p className="text-muted-foreground text-xs">
          {months === 1 ? t`Renews every month until you cancel.` : t`Renews every ${months} months until you cancel.`}
        </p>
      )}
    </dl>
  );
}
