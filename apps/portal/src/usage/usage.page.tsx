import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { formatDate, formatNumber } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { UsageBars } from "@marquekey/ui/usage-bars.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { BarChart3, ChevronLeft } from "lucide-react";
import { useEffect } from "react";
import { formatMoney } from "../infra/money.ts";
import { licenseQuery, prefetchUsagePage, usageQuery } from "../infra/queries.ts";
import { SignedIn } from "../infra/session.tsx";
import type { PortalUsage, PortalUsagePeriod } from "../infra/types.ts";
import { Unavailable } from "../infra/unavailable.tsx";
import { DisputeButton } from "./usage.dispute.tsx";

export const route = "/$slug/licenses/$licenseId/usage";

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-medium text-sm tabular-nums">{value}</dd>
    </div>
  );
}

function DisputeState({ period }: { period: PortalUsagePeriod }) {
  if (!period.isDisputed) {
    return null;
  }
  return (
    <p className="rounded-lg border border-warning/40 bg-warning/8 px-3.5 py-2.5 text-sm" role="status">
      {period.isDisputeResolved ? (
        <Trans>Your provider reviewed the dispute you sent for this period.</Trans>
      ) : (
        <Trans>You disputed this period. Your provider will review it.</Trans>
      )}
    </p>
  );
}

function CurrentPeriod({
  period,
  licenseId,
  offlinePolicy,
}: {
  period: PortalUsagePeriod;
  licenseId: string;
  offlinePolicy: PortalUsage["offlinePolicy"];
}) {
  const { t } = useLingui();
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="min-w-0 break-words font-semibold" translate="no">
          {period.meterLabel}
        </h3>
        {period.estimated && (
          <Badge tone="outline">
            <Trans>Estimated</Trans>
          </Badge>
        )}
        <span className="ml-auto text-muted-foreground text-xs tabular-nums">
          {formatDate(period.startsAt)} - {formatDate(period.endsAt)}
        </span>
      </div>
      {period.estimated && (
        <p className="text-muted-foreground text-sm">
          {offlinePolicy === "skip" ? (
            <Trans>No report arrived in this period, so no usage is counted for it yet.</Trans>
          ) : (
            <Trans>No report arrived in this period, so the number is an estimate from the last measured one.</Trans>
          )}
        </p>
      )}
      <UsageBars
        daily={period.daily}
        included={period.included}
        prepaid={period.prepaidQuantity}
        label={t`Daily usage of ${period.meterLabel}`}
      />
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        <Figure label={t`Peak so far`} value={formatNumber(period.observedMax)} />
        {period.billedValue !== period.observedMax && (
          <Figure label={t`Counted for billing`} value={formatNumber(period.billedValue)} />
        )}
        <Figure label={t`Included`} value={formatNumber(period.included)} />
        <Figure label={t`Prepaid`} value={formatNumber(period.prepaidQuantity)} />
        <Figure label={t`Excess`} value={formatNumber(period.overageUnits)} />
      </dl>
      {period.charge !== null && (
        <p className="text-sm">
          <span className="text-muted-foreground">
            <Trans>Charge if the period closed now:</Trans>
          </span>{" "}
          <span className="font-semibold tabular-nums">{formatMoney(period.charge, period.currency)}</span>
        </p>
      )}
      <DisputeState period={period} />
      {period.canDispute && <DisputeButton licenseId={licenseId} period={period} />}
    </li>
  );
}

function PreviousPeriods({ periods }: { periods: PortalUsagePeriod[] }) {
  if (periods.length === 0) {
    return null;
  }
  return (
    <section className="flex flex-col gap-3" aria-labelledby="previous-title">
      <h2 id="previous-title" className="font-semibold">
        <Trans>Previous periods</Trans>
      </h2>
      <ul className="divide-y rounded-xl border bg-card">
        {periods.map((period) => (
          <li key={period.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 text-sm">
            <span className="min-w-0 break-words">
              <span translate="no">{period.meterLabel}</span>
              <span className="text-muted-foreground tabular-nums">
                {" "}
                · {formatDate(period.startsAt)} - {formatDate(period.endsAt)}
              </span>
            </span>
            <span className="tabular-nums">
              <Trans>Peak {formatNumber(period.observedMax)}</Trans>
              {period.billedValue !== period.observedMax && (
                <>
                  <span aria-hidden="true"> · </span>
                  <Trans>Counted for billing: {formatNumber(period.billedValue)}</Trans>
                </>
              )}
              {period.overageUnits > 0 && (
                <>
                  <span aria-hidden="true"> · </span>
                  <Trans>Excess: {formatNumber(period.overageUnits)}</Trans>
                </>
              )}
            </span>
            {period.charge !== null && period.charge > 0 && (
              <span className="font-medium tabular-nums">{formatMoney(period.charge, period.currency)}</span>
            )}
            {period.status === "skipped" && (
              <span className="text-muted-foreground">
                <Trans>Not charged</Trans>
              </span>
            )}
            {period.isDisputed && (
              <Badge tone="outline">
                <Trans>Disputed</Trans>
              </Badge>
            )}
            {period.invoices.length > 0 && (
              <Link to="/invoices" className="inline-flex min-h-11 items-center text-link underline">
                <Trans>See invoice</Trans>
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Body({ usage, licenseId }: { usage: PortalUsage; licenseId: string }) {
  const { t } = useLingui();
  if (!usage.isShown || (usage.current.length === 0 && usage.previous.length === 0)) {
    return (
      <EmptyState
        icon={BarChart3}
        title={t`No usage to show`}
        description={<Trans>When this license reports usage that is measured, you will see it here.</Trans>}
      />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      {usage.current.length > 0 && (
        <section className="flex flex-col gap-3" aria-labelledby="current-title">
          <h2 id="current-title" className="font-semibold">
            <Trans>Current period</Trans>
          </h2>
          <ul className="flex flex-col gap-4">
            {usage.current.map((period) => (
              <CurrentPeriod
                key={period.id}
                period={period}
                licenseId={licenseId}
                offlinePolicy={usage.offlinePolicy}
              />
            ))}
          </ul>
        </section>
      )}
      <PreviousPeriods periods={usage.previous} />
    </div>
  );
}

function Detail({ licenseId, slug }: { licenseId: string; slug: string }) {
  const { t } = useLingui();
  const license = useQuery(licenseQuery(licenseId));
  const usage = useQuery(usageQuery(licenseId));
  if (usage.isError) {
    return <Unavailable error={usage.error} />;
  }
  if (!usage.data) {
    return <LoadingOrError error={null} />;
  }
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Usage`}</title>
      <Link
        to="/$slug/licenses/$licenseId"
        params={{ slug, licenseId }}
        className="inline-flex min-h-11 items-center gap-1 self-start text-muted-foreground text-sm hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        <Trans>Back to the license</Trans>
      </Link>
      <PageHeader
        icon={BarChart3}
        title={t`Usage`}
        description={license.data ? license.data.product.name : t`What this license has used`}
      />
      <Body usage={usage.data} licenseId={licenseId} />
    </div>
  );
}

export function Page() {
  const { slug, licenseId } = useParams({ strict: false }) as { slug: string; licenseId: string };
  const queryClient = useQueryClient();
  useEffect(() => {
    void prefetchUsagePage(queryClient, licenseId);
  }, [queryClient, licenseId]);
  return <SignedIn>{() => <Detail licenseId={licenseId} slug={slug} />}</SignedIn>;
}
