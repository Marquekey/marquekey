import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney } from "@marquekey/platform/money";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatDate, formatNumber } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BarChart3, Download } from "lucide-react";
import { useState } from "react";
import { useMode } from "../infra/mode.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { useAnomalyLabel } from "./usage-report.anomalies.ts";
import { downloadUsageExport, type ExportFormat, type UsageReport, usageReportQuery } from "./usage-report.queries.ts";

export const route = "/reports/usage";

export const permission: Permission = "events:read";

export const nav: NavEntry = { section: "reports", label: msg`Usage`, icon: BarChart3 };

const MONTH_CHOICES = [3, 6, 12, 24] as const;

export function monthChoices(maxMonths: number | undefined): number[] {
  if (maxMonths === undefined) {
    return [...MONTH_CHOICES];
  }
  return [...new Set([...MONTH_CHOICES.filter((choice) => choice < maxMonths), maxMonths])];
}

function ByMonth({ report }: { report: UsageReport }) {
  const { t, i18n } = useLingui();
  const peak = Math.max(1, ...report.months.map((item) => item.charge));
  return (
    <ListCard
      title={t`Excess by month`}
      description={t`Units above what the plan includes and prepaid, with the charge they add up to. Invoiced is what already went to a Stripe invoice.`}
    >
      {report.months.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <Trans>No excess in this window.</Trans>
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {report.months.map((item) => (
            <li key={`${item.month}-${item.currency}`} className="grid gap-1.5">
              <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
                <span className="font-medium tabular-nums">{item.month}</span>
                <span className="tabular-nums">{formatMoney(item.charge, item.currency, i18n.locale)}</span>
                <span className="text-muted-foreground tabular-nums">
                  {plural(item.overageUnits, { one: "# unit", other: "# units" })}
                </span>
                <span className="ml-auto text-muted-foreground text-xs tabular-nums">
                  {t`Invoiced ${formatMoney(item.invoicedCharge, item.currency, i18n.locale)}`}
                </span>
              </div>
              <div
                role="img"
                aria-label={t`Charge of ${item.month}`}
                className="h-2 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-ring"
                  style={{ width: `${Math.max(2, Math.round((item.charge / peak) * 100))}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </ListCard>
  );
}

function TopLicenses({ report }: { report: UsageReport }) {
  const { t, i18n } = useLingui();
  return (
    <ListCard title={t`Licenses with the most excess`}>
      <Table label={t`Licenses with the most excess`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Customer</Trans>
            </Th>
            <Th>
              <Trans>Meter</Trans>
            </Th>
            <Th align="end">
              <Trans>Excess</Trans>
            </Th>
            <Th align="end">
              <Trans>Charge</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={4}
            isLoading={false}
            error={null}
            isEmpty={report.topLicenses.length === 0}
            emptyIcon={BarChart3}
            emptyTitle={t`No license went over its included usage`}
            emptyDescription={t`When one does, it shows up here with the charge it adds.`}
          />
          {report.topLicenses.map((item) => (
            <TableRow key={`${item.licenseId}-${item.meterKey}`}>
              <Td className="break-words font-medium">
                <Link to={`/licenses/${item.licenseId}`} className="text-link underline-offset-4 hover:underline">
                  {item.customerName ?? item.licenseId}
                </Link>
              </Td>
              <Td>
                <code translate="no" className="font-mono text-xs">
                  {item.meterKey}
                </code>
              </Td>
              <Td align="end" className="tabular-nums">
                {formatNumber(item.overageUnits)}
              </Td>
              <Td align="end" className="tabular-nums">
                {formatMoney(item.charge, item.currency, i18n.locale)}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
    </ListCard>
  );
}

function Anomalies({ report }: { report: UsageReport }) {
  const { t } = useLingui();
  const label = useAnomalyLabel();
  return (
    <ListCard
      title={t`Open anomalies`}
      description={t`Signals in periods that have not closed. Nothing is turned off: you decide whether to override the value, talk to the customer or not renew.`}
    >
      {report.anomalies.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <Trans>No open anomalies.</Trans>
        </p>
      ) : (
        <ul className="flex flex-col divide-y">
          {report.anomalies.map((item) => (
            <li
              key={`${item.periodId}-${item.kind}-${String(item.detail.ref ?? "")}`}
              className="flex flex-col gap-1 py-2.5"
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone="warning" hasGlyph>
                  {label(item.kind)}
                </Badge>
                <Link
                  to={`/licenses/${item.licenseId}`}
                  className="font-medium text-link underline-offset-4 hover:underline"
                >
                  {item.customerName ?? item.licenseId}
                </Link>
                <code translate="no" className="font-mono text-muted-foreground text-xs">
                  {item.meterKey}
                </code>
                <span className="ml-auto text-muted-foreground text-xs">{formatDate(item.at)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </ListCard>
  );
}

function ExportCard({ productId }: { productId: string | null }) {
  const { t } = useLingui();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [format, setFormat] = useState<ExportFormat>("csv");
  const download = useMutation({ mutationFn: () => downloadUsageExport(productId, format, from, to) });
  return (
    <ListCard
      title={t`Export`}
      description={t`One row per license, meter and period with the highest value, whether it was estimated, any override, the excess and its charge. Use it to invoice outside Stripe.`}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>From</Trans>
          </span>
          <input
            type="date"
            value={from}
            max={to || undefined}
            onChange={(event) => setFrom(event.target.value)}
            className="h-9 rounded-md border bg-background px-2 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>To</Trans>
          </span>
          <input
            type="date"
            value={to}
            min={from || undefined}
            onChange={(event) => setTo(event.target.value)}
            className="h-9 rounded-md border bg-background px-2 text-sm"
          />
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="usage-export-format" className="text-muted-foreground">
            <Trans>Format</Trans>
          </label>
          <Select
            id="usage-export-format"
            value={format}
            onChange={(event) => setFormat(event.target.value as ExportFormat)}
          >
            <option value="csv">CSV</option>
            <option value="jsonl">JSON Lines</option>
          </Select>
        </div>
        <Button onClick={() => download.mutate()} disabled={download.isPending}>
          <Download aria-hidden="true" className="size-4" />
          <Trans>Download</Trans>
        </Button>
      </div>
      <FormError error={download.error} />
    </ListCard>
  );
}

export function UsageReportBody({ productId }: { productId: string | null }) {
  const [mode] = useMode();
  const [months, setMonths] = useState<number | null>(null);
  const report = useQuery(usageReportQuery(mode, productId, months));
  const choices = monthChoices(report.data?.maxMonths);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex justify-end">
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor="usage-report-window" className="text-muted-foreground">
            <Trans>Window</Trans>
          </label>
          <Select
            id="usage-report-window"
            value={String(months ?? report.data?.window ?? "")}
            disabled={report.isPending}
            onChange={(event) => setMonths(Number(event.target.value))}
          >
            {choices.map((choice) => (
              <option key={choice} value={choice}>
                {plural(choice, { one: "# month", other: "# months" })}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {report.data ? (
        <>
          <ByMonth report={report.data} />
          <div className="grid gap-6 lg:grid-cols-2">
            <TopLicenses report={report.data} />
            <Anomalies report={report.data} />
          </div>
        </>
      ) : (
        <LoadingOrError error={report.error} />
      )}
      <ExportCard productId={productId} />
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  return (
    <>
      <title>{t`Usage`}</title>
      <PageHeader
        icon={BarChart3}
        title={t`Usage`}
        description={t`What your customers use above their plans, the signals worth a look and the data to invoice it.`}
      />
      <UsageReportBody productId={productId} />
    </>
  );
}
