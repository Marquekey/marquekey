import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { ReportKind, ReportTable } from "./reports.queries.ts";

const number = (value: string | undefined) => Number(value ?? 0);

function BarRow({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
  const width = max === 0 ? 0 : Math.max(2, Math.round((Math.abs(value) / max) * 100));
  return (
    <div className="grid grid-cols-[minmax(6rem,10rem)_1fr_auto] items-center gap-3 text-sm">
      <span className="truncate text-muted-foreground">{label}</span>
      <div className="h-3 rounded-sm bg-muted" aria-hidden>
        <div className="h-3 rounded-r-sm bg-primary" style={{ width: `${width}%` }} />
      </div>
      <span className="tabular-nums">{text}</span>
    </div>
  );
}

function Cohorts({ table }: { table: ReportTable }) {
  const { t } = useLingui();
  const offsets = [...new Set(table.rows.map((row) => number(row.month_offset)))].sort((a, b) => a - b);
  const cells = new Map(table.rows.map((row) => [`${row.cohort}|${row.group}|${number(row.month_offset)}`, row]));
  const keys = [...new Set(table.rows.map((row) => `${row.cohort}|${row.group}`))];
  const cell = (key: string, offset: number) => cells.get(`${key}|${offset}`);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-1 text-sm">
        <caption className="sr-only">{t`Share of licenses still active, by month of creation`}</caption>
        <thead>
          <tr>
            <th scope="col" className="text-left font-medium">
              {t`Cohort`}
            </th>
            <th scope="col" className="text-right font-medium">
              {t`Licenses`}
            </th>
            {offsets.map((offset) => (
              <th key={offset} scope="col" className="text-center font-medium tabular-nums">
                {t`Month ${offset}`}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => {
            const [cohort = "", group = ""] = key.split("|");
            return (
              <tr key={key}>
                <th scope="row" className="whitespace-nowrap text-left font-normal">
                  {cohort}
                  {group === "all" ? "" : ` · ${group}`}
                </th>
                <td className="text-right tabular-nums">{cell(key, 0)?.size}</td>
                {offsets.map((offset) => {
                  const found = cell(key, offset);
                  const share = found ? number(found.retention) : null;
                  return (
                    <td
                      key={offset}
                      className="rounded-sm text-center tabular-nums"
                      style={
                        share === null
                          ? undefined
                          : {
                              backgroundColor: `color-mix(in oklab, var(--color-primary) ${Math.round(share * 90)}%, transparent)`,
                            }
                      }
                    >
                      <span className="rounded-sm bg-background/80 px-1">
                        {share === null ? "" : `${Math.round(share * 100)}%`}
                      </span>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Funnel({ table }: { table: ReportTable }) {
  const { t } = useLingui();
  const all = table.rows.filter((row) => row.source === "all");
  const last = all.at(-1);
  if (!last) {
    return null;
  }
  const steps = [
    [t`Started`, number(last.started)],
    [t`Claimed`, number(last.claimed)],
    [t`First activation`, number(last.activated)],
    [t`Extended`, number(last.extended)],
    [t`Converted`, number(last.converted)],
  ] as const;
  const hours = (value: string | undefined) => (value ? t`${value} h` : "-");
  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-medium text-sm">{t`Trials started in ${last.month}`}</h3>
      {steps.map(([label, value]) => (
        <BarRow key={label} label={label} value={value} max={number(last.started)} text={String(value)} />
      ))}
      <p className="text-muted-foreground text-xs">
        {t`Median time to claim ${hours(last.median_claim_hours)}, to first activation ${hours(last.median_first_activation_hours)}, to convert ${hours(last.median_conversion_hours)}.`}
      </p>
    </div>
  );
}

function useChurnLabel() {
  const { t } = useLingui();
  const entities: Record<string, string> = { license: t`License`, subscription: t`Subscription` };
  const reasons: Record<string, string> = {
    revoked: t`Revoked`,
    dunning: t`Unpaid`,
    contract_ended: t`Contract ended`,
    canceled: t`Canceled`,
  };
  return (entity = "", reason = "") => {
    const what = entities[entity] ?? entity;
    const why = reasons[reason] ?? reason;
    return t`${what} · ${why}`;
  };
}

function Churn({ table }: { table: ReportTable }) {
  const label = useChurnLabel();
  const totals = new Map<string, number>();
  for (const row of table.rows) {
    const key = label(row.entity, row.reason);
    totals.set(key, (totals.get(key) ?? 0) + number(row.count));
  }
  const entries = [...totals].sort((a, b) => b[1] - a[1]);
  const max = entries[0]?.[1] ?? 0;
  return (
    <div className="flex flex-col gap-3">
      {entries.map(([label, value]) => (
        <BarRow key={label} label={label} value={value} max={max} text={String(value)} />
      ))}
    </div>
  );
}

function Mrr({ table }: { table: ReportTable }) {
  const { t } = useLingui();
  const max = Math.max(0, ...table.rows.map((row) => Math.abs(number(row.net))));
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground text-xs">{t`Net MRR movement per month, in minor units. Estimates: Stripe is the source of truth.`}</p>
      {table.rows.map((row) => {
        const net = number(row.net);
        const width = max === 0 ? 0 : Math.round((Math.abs(net) / max) * 50);
        return (
          <div
            key={`${row.month}${row.currency}`}
            className="grid grid-cols-[6rem_1fr_6rem] items-center gap-3 text-sm"
          >
            <span className="text-muted-foreground">
              {row.month} {(row.currency ?? "").toUpperCase()}
            </span>
            <div className="relative h-3" aria-hidden>
              <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
              <div
                className={`absolute inset-y-0 rounded-sm ${net < 0 ? "bg-destructive" : "bg-success"}`}
                style={net < 0 ? { right: "50%", width: `${width}%` } : { left: "50%", width: `${width}%` }}
              />
            </div>
            <span className="text-right tabular-nums">
              {net > 0 ? "+" : ""}
              {net}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function ReportChart({ kind, table }: { kind: ReportKind; table: ReportTable }): ReactNode {
  if (table.rows.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <Trans>No data for this period.</Trans>
      </p>
    );
  }
  switch (kind) {
    case "cohorts":
      return <Cohorts table={table} />;
    case "trial_funnel":
      return <Funnel table={table} />;
    case "churn":
      return <Churn table={table} />;
    case "mrr_movements":
      return <Mrr table={table} />;
  }
}
