import { Trans } from "@lingui/react/macro";
import { formatNumber } from "@marquekey/ui/format.ts";
import { Meter } from "@marquekey/ui/meter.tsx";
import { Check } from "lucide-react";
import type { PortalLicenseDetail } from "../infra/types.ts";

function LimitRow({
  limit,
  usage,
}: {
  limit: PortalLicenseDetail["limits"][number];
  usage: PortalLicenseDetail["usage"];
}) {
  const used = usage?.current[limit.code];
  const peak = usage?.maxObserved[limit.code];
  const percent = used !== undefined && limit.max > 0 ? Math.round((used / limit.max) * 100) : null;
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium text-sm">{limit.label}</span>
        <span className="text-sm tabular-nums">
          {used === undefined ? (
            <>
              {formatNumber(limit.max)}
              {limit.unit ? ` ${limit.unit}` : ""}
            </>
          ) : (
            <Trans>
              {formatNumber(used)} of {formatNumber(limit.max)}
              {limit.unit ? ` ${limit.unit}` : ""}
            </Trans>
          )}
        </span>
      </div>
      {percent !== null && <Meter value={percent} label={limit.label} />}
      {peak !== undefined && (
        <p className="text-muted-foreground text-xs tabular-nums">
          <Trans>Highest recently: {formatNumber(peak)}</Trans>
        </p>
      )}
    </li>
  );
}

export function LicensePlan({ license }: { license: PortalLicenseDetail }) {
  if (license.features.length === 0 && license.limits.length === 0) {
    return null;
  }
  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-labelledby="plan-title">
      <h2 id="plan-title" className="font-semibold">
        <Trans>What is included</Trans>
      </h2>
      {license.features.length > 0 && (
        <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {license.features.map((feature) => (
            <li key={feature.code} className="flex items-start gap-2 text-sm">
              <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
              {feature.label}
            </li>
          ))}
        </ul>
      )}
      {license.limits.length > 0 && (
        <ul className="flex flex-col gap-4 border-t pt-4">
          {license.limits.map((limit) => (
            <LimitRow key={limit.code} limit={limit} usage={license.usage} />
          ))}
        </ul>
      )}
    </section>
  );
}
