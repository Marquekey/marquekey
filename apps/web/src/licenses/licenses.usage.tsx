import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { formatDate, formatNumber, limitText } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { Meter } from "@marquekey/ui/meter.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { usageQuery } from "./licenses.queries.ts";

export function LicenseUsagePanel({ licenseId }: { licenseId: string }) {
  const { t } = useLingui();
  const usage = useQuery(usageQuery(licenseId));
  if (!usage.data) {
    return <LoadingOrError error={usage.error} />;
  }
  const data = usage.data;
  const codes = [
    ...new Set([...Object.keys(data.current), ...Object.keys(data.limits), ...Object.keys(data.maxUsageObserved)]),
  ].sort();
  return (
    <ListCard
      title={t`Usage`}
      description={t`Reported by the instances between ${formatDate(data.from)} and ${formatDate(data.to)}. The total is the latest value of each active instance, added up.`}
    >
      {codes.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <Trans>No usage reported yet. Apps send counters with their refresh.</Trans>
        </p>
      ) : (
        <ul className="flex flex-col gap-4">
          {codes.map((code) => {
            const current = data.current[code] ?? 0;
            const max = data.limits[code];
            const isOver = data.overLimit.some((item) => item.limit === code);
            return (
              <li key={code} className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-baseline gap-2 text-sm">
                  <code translate="no" className="font-mono text-xs">
                    {code}
                  </code>
                  <span className="font-medium">{formatNumber(current)}</span>
                  <span className="text-muted-foreground">{t`of ${limitText(max)}`}</span>
                  {isOver && (
                    <Badge tone="warning" hasGlyph>
                      <Trans>Over the limit</Trans>
                    </Badge>
                  )}
                  <span className="ml-auto text-muted-foreground text-xs">
                    {t`Peak ${formatNumber(data.maxUsageObserved[code] ?? 0)}`}
                  </span>
                </div>
                {max !== undefined && max > 0 && (
                  <Meter value={Math.round((current / max) * 100)} label={t`Usage of ${code}`} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </ListCard>
  );
}
