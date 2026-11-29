import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@marquekey/ui/card.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import type { ReactNode } from "react";
import { useAllows } from "../infra/can.ts";
import { isOpen, type SimulatorRun, type SimulatorStatus } from "./simulator.queries.ts";

const STATUS_LABELS: Record<SimulatorStatus, ReturnType<typeof msg>> = {
  queued: msg`Waiting for the worker`,
  running: msg`Running`,
  completed: msg`Completed`,
  cancelled: msg`Cancelled`,
  failed: msg`Failed`,
};

const TONES = {
  queued: "neutral",
  running: "warning",
  completed: "success",
  cancelled: "neutral",
  failed: "destructive",
} as const;

export const SCENARIO_LABELS = {
  activate: msg`Activate all at once`,
  steady: msg`Steady use`,
  offline: msg`Offline files`,
  server_down: msg`Server down`,
};

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-semibold text-2xl tabular-nums tracking-tight">{children}</dd>
    </div>
  );
}

export function RunSummary({
  run,
  onCancel,
  isCancelling,
}: {
  run: SimulatorRun;
  onCancel: () => void;
  isCancelling: boolean;
}) {
  const { t, i18n } = useLingui();
  const canCancel = useAllows("simulator.cancel", run.productId);
  const summary = run.summary;
  const errors = Object.entries(summary?.errors ?? {});
  const states = Object.entries(summary?.states ?? {});
  return (
    <Card aria-live="polite">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {i18n._(SCENARIO_LABELS[run.scenario])}
          <Badge tone={TONES[run.status]} hasGlyph>
            {i18n._(STATUS_LABELS[run.status])}
          </Badge>
        </CardTitle>
        <p className="text-muted-foreground text-xs">
          {plural(run.instances, { one: "# instance", other: "# instances" })}
          {t`, up to ${run.minutes} min, usage ${run.usageProfile}`}
          {run.startedAt && ` - ${formatDateTime(run.startedAt, { dateStyle: "short", timeStyle: "medium" })}`}
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {isOpen(run) && canCancel && (
          <div>
            <Button variant="outline" onClick={onCancel} isLoading={isCancelling} disabled={run.cancelRequested}>
              {run.cancelRequested ? <Trans>Stopping</Trans> : <Trans>Stop and deactivate</Trans>}
            </Button>
          </div>
        )}
        {summary && (
          <>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Figure label={t`Accepted`}>{summary.accepted}</Figure>
              <Figure label={t`Rejected`}>{summary.rejected}</Figure>
              <Figure label={t`Calls`}>{summary.calls}</Figure>
              <Figure label={t`Deactivated at the end`}>{summary.deactivated}</Figure>
            </dl>
            <p className="text-sm">
              <Trans>
                Latency: {summary.latencyMs.p50} ms median, {summary.latencyMs.p95} ms at p95, {summary.latencyMs.max}{" "}
                ms at most.
              </Trans>
            </p>
            {summary.failure && (
              <p role="alert" className="text-destructive text-sm">
                <Trans>
                  The run ended with <span translate="no">{summary.failure}</span>.
                </Trans>
              </p>
            )}
            {errors.length > 0 && (
              <section className="flex flex-col gap-1.5">
                <h3 className="font-semibold text-sm">
                  <Trans>Errors by code</Trans>
                </h3>
                <ul className="flex flex-wrap gap-2">
                  {errors.map(([code, count]) => (
                    <li key={code}>
                      <Badge tone="warning" hasGlyph>
                        <span translate="no">{code}</span> {count}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {states.length > 0 && (
              <section className="flex flex-col gap-1.5">
                <h3 className="font-semibold text-sm">
                  <Trans>License state of the instances</Trans>
                </h3>
                <ul className="flex flex-wrap gap-2">
                  {states.map(([state, count]) => (
                    <li key={state}>
                      <Badge tone="outline">
                        <span translate="no">{state}</span> {count}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
