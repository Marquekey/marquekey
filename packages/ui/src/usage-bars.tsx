import { useLingui } from "@lingui/react/macro";
import { cn } from "./class-names.ts";
import { formatDate, formatNumber } from "./format.ts";

const MIN_BAR_PERCENT = 4;

export function UsageBars({
  daily,
  included,
  prepaid = 0,
  label,
  className,
}: {
  daily: Record<string, number>;
  included: number;
  prepaid?: number;
  label: string;
  className?: string;
}) {
  const { t } = useLingui();
  const days = Object.entries(daily).sort(([a], [b]) => (a < b ? -1 : 1));
  if (days.length === 0) {
    return null;
  }
  const covered = included + prepaid;
  const peak = Math.max(covered, ...days.map(([, value]) => value), 1);
  const peakValue = Math.max(...days.map(([, value]) => value));
  const isOver = (value: number) => value > covered && covered > 0;
  const dayOf = (day: string) => formatDate(`${day}T00:00:00Z`, { dateStyle: "medium", timeZone: "UTC" });
  return (
    <figure className={cn("flex flex-col gap-1.5", className)}>
      <div className="relative h-24 rounded-md bg-muted/40 px-1 pt-1" role="img" aria-label={label}>
        <div className="flex h-full items-end gap-px">
          {days.map(([day, value]) => (
            <div
              key={day}
              title={
                isOver(value)
                  ? t`${dayOf(day)}: ${formatNumber(value)}, over what is covered`
                  : `${dayOf(day)}: ${formatNumber(value)}`
              }
              className={cn("min-w-px flex-1 rounded-t-sm", isOver(value) ? "bg-warning" : "bg-primary")}
              style={{ height: `${Math.max(MIN_BAR_PERCENT, (value / peak) * 100)}%` }}
            />
          ))}
        </div>
        {covered > 0 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 border-foreground/50 border-t border-dashed"
            style={{ bottom: `${(covered / peak) * 100}%` }}
          />
        )}
      </div>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 text-muted-foreground text-xs tabular-nums">
        <span>{t`Peak ${formatNumber(peakValue)}`}</span>
        {covered > 0 && (
          <span>
            {prepaid > 0
              ? t`Dashed line: ${formatNumber(covered)} included and prepaid`
              : t`Dashed line: ${formatNumber(included)} included`}
          </span>
        )}
      </figcaption>
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">{t`Day`}</th>
              <th scope="col">{t`Units`}</th>
              <th scope="col">{t`Over what is covered`}</th>
            </tr>
          </thead>
          <tbody>
            {days.map(([day, value]) => (
              <tr key={day}>
                <th scope="row">{dayOf(day)}</th>
                <td>{formatNumber(value)}</td>
                <td>{isOver(value) ? t`Yes` : t`No`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
