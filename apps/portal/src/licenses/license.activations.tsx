import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { timeAgo } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Server } from "lucide-react";
import { api, apiText } from "../infra/api.ts";
import { downloadText } from "../infra/download.ts";
import { activationsQuery } from "../infra/queries.ts";
import type { PortalActivation, PortalLicenseDetail } from "../infra/types.ts";

function ActivationRow({
  activation,
  license,
  limitLabels,
}: {
  activation: PortalActivation;
  license: PortalLicenseDetail;
  limitLabels: Map<string, string>;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const deactivate = useMutation({
    mutationFn: () => api("POST", `/v1/portal/activations/${activation.id}/deactivate`),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["activations", activation.licenseId] }),
        queryClient.invalidateQueries({ queryKey: ["license", activation.licenseId] }),
        queryClient.invalidateQueries({ queryKey: ["licenses"] }),
      ]),
  });
  const bundle = useMutation({
    mutationFn: () => apiText("POST", `/v1/portal/activations/${activation.id}/bundle`),
    onSuccess: (text) => downloadText(`${activation.id}.mkb`, text),
  });
  const isActive = activation.status === "active";
  const usage = activation.usage ? Object.entries(activation.usage) : [];
  return (
    <li className="flex flex-col gap-2 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium text-sm" translate="no">
            {activation.hostname ?? t`Unknown host`}
          </p>
          <p className="text-muted-foreground text-xs">
            {activation.version && <span translate="no">{["v", activation.version, " · "]}</span>}
            <Trans>Last seen {timeAgo(activation.lastSeenAt)}</Trans>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={isActive ? "success" : "neutral"} hasGlyph>
            {isActive ? <Trans>Active</Trans> : <Trans>Deactivated</Trans>}
          </Badge>
          <Badge tone="outline">{activation.isOffline ? <Trans>Offline</Trans> : <Trans>Online</Trans>}</Badge>
        </div>
      </div>
      {usage.length > 0 && (
        <p className="text-muted-foreground text-xs tabular-nums" translate="no">
          {usage.map(([key, value]) => `${limitLabels.get(key) ?? key}: ${value}`).join(" · ")}
        </p>
      )}
      {license.isManager && isActive && (
        <div className="flex flex-wrap gap-2">
          {activation.isOffline && license.canDownloadBundle && (
            <Button variant="outline" size="sm" isLoading={bundle.isPending} onClick={() => bundle.mutate()}>
              <Download aria-hidden="true" />
              <Trans>Download activation file</Trans>
            </Button>
          )}
          {activation.holdsPlace && (
            <ConfirmButton
              variant="outline"
              size="sm"
              title={t`Deactivate this instance?`}
              description={
                <Trans>
                  Use this when the instance is lost or gone. It frees the place for another instance, and the instance
                  stops being licensed once its current document expires.
                </Trans>
              }
              confirmLabel={t`Deactivate`}
              onConfirm={() => deactivate.mutate()}
            >
              <Trans>Deactivate lost instance</Trans>
            </ConfirmButton>
          )}
        </div>
      )}
      <FormError error={deactivate.error ?? bundle.error} />
    </li>
  );
}

export function LicenseActivations({ license }: { license: PortalLicenseDetail }) {
  const query = useInfiniteQuery(activationsQuery(license.id));
  const rows = query.data?.pages.flatMap((page) => page.data) ?? [];
  const limitLabels = new Map(license.limits.map((limit) => [limit.code, limit.label]));
  return (
    <section className="flex flex-col gap-3" aria-labelledby="activations-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="activations-title" className="flex items-center gap-2 font-semibold">
          <Server aria-hidden="true" className="size-4 text-ring" />
          <Trans>Instances</Trans>
        </h2>
        {query.data && (
          <p className="text-muted-foreground text-sm tabular-nums">
            <Trans>
              {license.placesInUse} of {license.maxActivations} in use
            </Trans>
          </p>
        )}
      </div>
      {query.isPending || query.isError ? <LoadingOrError error={query.error} /> : null}
      {query.data && rows.length === 0 && (
        <p className="rounded-xl border bg-card px-5 py-4 text-muted-foreground text-sm">
          <Trans>No instance has activated this license yet.</Trans>
        </p>
      )}
      {rows.length > 0 && (
        <ul className="divide-y rounded-xl border bg-card">
          {rows.map((activation) => (
            <ActivationRow key={activation.id} activation={activation} license={license} limitLabels={limitLabels} />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          isLoading={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
        >
          <Trans>Show more</Trans>
        </Button>
      )}
    </section>
  );
}
