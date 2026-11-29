import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { testOrLive } from "@marquekey/platform/modes";
import { formatMoney } from "@marquekey/platform/money";
import { Badge } from "@marquekey/ui/badge.tsx";
import { formatDate, formatNumber } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { UsageBars } from "@marquekey/ui/usage-bars.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import { useId, useState } from "react";
import { PeriodActions } from "../enterprise/metering/metering.actions.tsx";
import { useMeteringLocked } from "../enterprise/metering/metering.price.tsx";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import { useAnomalyLabel } from "../usage-report/usage-report.anomalies.ts";
import {
  breakdownQuery,
  periodsQuery,
  type UsageBreakdown,
  type UsagePeriod,
  type UsagePeriodStatus,
} from "./licenses.queries.ts";

export function anomalyKey(anomaly: UsagePeriod["anomalies"][number]) {
  return `${anomaly.kind}-${anomaly.at}-${String(anomaly.detail?.ref ?? "")}`;
}

const LIVE = new Set<UsagePeriodStatus>(["open", "closing"]);

function StatusBadge({ status }: { status: UsagePeriodStatus }) {
  switch (status) {
    case "open":
      return (
        <Badge tone="success" hasGlyph>
          <Trans>In progress</Trans>
        </Badge>
      );
    case "closing":
      return (
        <Badge tone="warning" hasGlyph>
          <Trans>Closing</Trans>
        </Badge>
      );
    case "billing":
      return (
        <Badge tone="warning" hasGlyph>
          <Trans>Billing</Trans>
        </Badge>
      );
    case "invoiced":
      return (
        <Badge tone="neutral" hasGlyph>
          <Trans>Invoiced</Trans>
        </Badge>
      );
    case "exported":
      return (
        <Badge tone="neutral" hasGlyph>
          <Trans>Exported</Trans>
        </Badge>
      );
    case "skipped":
      return (
        <Badge tone="neutral" hasGlyph>
          <Trans>Skipped</Trans>
        </Badge>
      );
    case "failed":
      return (
        <Badge tone="destructive" hasGlyph>
          <Trans>Failed</Trans>
        </Badge>
      );
  }
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-medium text-sm tabular-nums">{value}</dd>
    </div>
  );
}

function Dispute({ period }: { period: UsagePeriod }) {
  if (period.disputedAt === null) {
    return null;
  }
  const isResolved = period.disputeResolvedAt !== null;
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning/8 px-3.5 py-2.5 text-sm">
      <p className="font-medium">
        {isResolved ? <Trans>Dispute resolved</Trans> : <Trans>The customer disputed this period</Trans>}
        <span className="font-normal text-muted-foreground"> · {formatDate(period.disputedAt)}</span>
      </p>
      <p translate="no" className="whitespace-pre-wrap break-words">
        {period.disputeMessage}
      </p>
      {isResolved && period.disputeResolution && (
        <p className="break-words text-muted-foreground">
          <Trans>Resolution:</Trans> <span translate="no">{period.disputeResolution}</span>
        </p>
      )}
      {!isResolved && period.holdOnDispute && LIVE.has(period.status) && (
        <p className="text-muted-foreground">
          <Trans>This meter waits for the dispute before billing.</Trans>
        </p>
      )}
    </div>
  );
}

function LateReports({ count }: { count: number }) {
  if (count === 0) {
    return null;
  }
  return (
    <p>
      <Badge tone="warning" hasGlyph>
        <Trans>Late report</Trans>
      </Badge>{" "}
      <span className="text-muted-foreground text-xs">
        {plural(count, {
          one: "# report arrived after the grace ended and does not change the period.",
          other: "# reports arrived after the grace ended and do not change the period.",
        })}
      </span>
    </p>
  );
}

export function BreakdownView({ data }: { data: UsageBreakdown }) {
  const { t } = useLingui();
  const total = formatNumber(data.totalActivations);
  return (
    <div className="flex flex-col gap-3">
      {data.activations.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <Trans>No instance reported this meter in the period.</Trans>
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {data.activations.map((entry) => {
            const name = entry.hostname ?? entry.activationId;
            return (
              <li key={entry.activationId} className="flex flex-col gap-1">
                <span translate="no" className="break-all font-mono text-xs">
                  {name}
                </span>
                <UsageBars daily={entry.daily} included={0} label={t`Daily usage of ${data.meterKey} on ${name}`} />
              </li>
            );
          })}
        </ul>
      )}
      {data.totalActivations > data.activations.length && (
        <p className="text-muted-foreground text-xs">
          {plural(data.activations.length, {
            one: `Showing # of ${total} instances, the one with the highest peak.`,
            other: `Showing # of ${total} instances, those with the highest peak.`,
          })}
        </p>
      )}
    </div>
  );
}

function Breakdown({ period }: { period: UsagePeriod }) {
  const [isOpen, setIsOpen] = useState(false);
  const regionId = useId();
  const query = useQuery({ ...breakdownQuery(period.id), enabled: isOpen });
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={regionId}
        onClick={() => setIsOpen(!isOpen)}
        className="inline-flex items-center gap-1 self-start text-muted-foreground text-sm hover:text-foreground"
      >
        <Chevron aria-hidden="true" className="size-4" />
        <Trans>Usage by instance</Trans>
      </button>
      <div id={regionId} hidden={!isOpen}>
        {isOpen && (query.data ? <BreakdownView data={query.data} /> : <LoadingOrError error={query.error} />)}
      </div>
    </div>
  );
}

function InvoiceLinks({ period }: { period: UsagePeriod }) {
  const [mode] = useMode();
  const path = testOrLive(mode) === "test" ? "test/invoices" : "invoices";
  return (
    <div className="text-muted-foreground text-xs">
      <p className="flex flex-wrap gap-x-3 gap-y-1">
        {period.invoices.map((invoice) => (
          <a
            key={`${invoice.kind}-${invoice.stripeInvoiceId}`}
            href={`https://dashboard.stripe.com/${encodeURIComponent(invoice.stripeAccountId)}/${path}/${encodeURIComponent(invoice.stripeInvoiceId)}`}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-link underline-offset-4 hover:underline"
          >
            <code translate="no" className="font-mono">
              {invoice.stripeInvoiceId}
            </code>
            <ExternalLink aria-hidden="true" className="size-3" />
            <span className="sr-only">
              <Trans>(opens Stripe in a new tab)</Trans>
            </span>
          </a>
        ))}
      </p>
      {period.status === "invoiced" && (
        <p>
          <Trans>Refund or credit in Stripe</Trans>
        </p>
      )}
    </div>
  );
}

function PeriodCard({
  period,
  productId,
  resellerId,
}: {
  period: UsagePeriod;
  productId: string;
  resellerId: string | null;
}) {
  const { t, i18n } = useLingui();
  const anomalyLabel = useAnomalyLabel();
  const isLocked = useMeteringLocked();
  const isUnbilled = isLocked && LIVE.has(period.status);
  const name = period.meterLabels[i18n.locale] ?? period.meterLabels.en ?? period.meterKey;
  const money = (amount: number | null) =>
    amount === null ? t`Measure only` : formatMoney(amount, period.currency, i18n.locale);
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="font-medium text-sm">
          <span translate="no">{name}</span>
        </h3>
        <code translate="no" className="font-mono text-muted-foreground text-xs">
          {period.meterKey}
        </code>
        <StatusBadge status={period.status} />
        {period.estimated && (
          <Badge tone="outline">
            <Trans>Estimated</Trans>
          </Badge>
        )}
        <span className="ml-auto text-muted-foreground text-xs tabular-nums">
          {formatDate(period.startsAt)} - {formatDate(period.endsAt)}
        </span>
      </div>
      <UsageBars
        daily={period.daily}
        included={period.included}
        prepaid={period.prepaidQuantity}
        label={t`Daily usage of ${period.meterKey}`}
      />
      <LateReports count={period.lateReports} />
      <Breakdown period={period} />
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-5">
        <Figure label={t`Observed peak`} value={formatNumber(period.observedMax)} />
        <Figure label={t`Billed value`} value={formatNumber(period.overrideValue ?? period.observedMax)} />
        <Figure label={t`Included`} value={formatNumber(period.included)} />
        <Figure label={t`Prepaid`} value={formatNumber(period.prepaidQuantity)} />
        <Figure label={t`Excess`} value={formatNumber(period.overageUnits)} />
      </dl>
      {isUnbilled ? (
        <p className="text-muted-foreground text-sm">
          <Trans>Not billed without a license with usage metering. The period closes as exported.</Trans>
        </p>
      ) : (
        <p className="text-sm tabular-nums">
          <span className="text-muted-foreground">
            {LIVE.has(period.status) ? <Trans>Charge if it closed now:</Trans> : <Trans>Charge:</Trans>}
          </span>{" "}
          <span className="font-medium">{money(period.charge)}</span>
        </p>
      )}
      {period.overrideValue !== null && (
        <p className="break-words text-sm">
          <Trans>Overridden to {formatNumber(period.overrideValue)}:</Trans>{" "}
          <span translate="no">{period.overrideReason}</span>
        </p>
      )}
      {period.anomalies.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {period.anomalies.map((anomaly) => (
            <li key={anomalyKey(anomaly)}>
              <Badge tone="warning" hasGlyph>
                {anomalyLabel(anomaly.kind)}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <Dispute period={period} />
      {period.invoices.length > 0 && <InvoiceLinks period={period} />}
      <PeriodActions period={period} productId={productId} resellerId={resellerId} />
    </li>
  );
}

export function LicensePeriods({
  licenseId,
  productId,
  resellerId,
}: {
  licenseId: string;
  productId: string;
  resellerId: string | null;
}) {
  const { t } = useLingui();
  const query = useInfiniteQuery(periodsQuery(licenseId));
  if (!query.data) {
    return <LoadingOrError error={query.error} />;
  }
  const periods = itemsOf(query.data);
  const live = periods.filter((period) => LIVE.has(period.status));
  const past = periods.filter((period) => !LIVE.has(period.status));
  return (
    <ListCard
      title={t`Metered usage`}
      description={t`The usage of each meter in every billing period, with the charge it produces.`}
    >
      {periods.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <Trans>No meter measures this license yet. Create one in Products, Meters.</Trans>
        </p>
      ) : (
        <>
          {live.length > 0 && (
            <ul className="flex flex-col gap-3">
              {live.map((period) => (
                <PeriodCard key={period.id} period={period} productId={productId} resellerId={resellerId} />
              ))}
            </ul>
          )}
          {past.length > 0 && (
            <section className="flex flex-col gap-3" aria-label={t`Previous periods`}>
              <h3 className="font-medium text-muted-foreground text-sm">
                <Trans>Previous periods</Trans>
              </h3>
              <ul className="flex flex-col gap-3">
                {past.map((period) => (
                  <PeriodCard key={period.id} period={period} productId={productId} resellerId={resellerId} />
                ))}
              </ul>
            </section>
          )}
          <LoadMore list={query} />
        </>
      )}
    </ListCard>
  );
}
