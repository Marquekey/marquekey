import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatTimeOrNever } from "@marquekey/ui/format.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Server } from "lucide-react";
import { useState } from "react";
import { eventsQuery, NO_EVENT_FILTERS } from "../events/events.queries.ts";
import { api } from "../infra/api.ts";
import { useAllows, useCan, useOwnsRecord } from "../infra/can.ts";
import { itemsOf, useAllItems } from "../infra/paged.ts";
import { activationsQuery, LICENSES_KEY, type LicenseUsage, usageQuery } from "../licenses/licenses.queries.ts";
import { planQuery } from "../plans/plans.queries.ts";
import { describeInstances, type Instance } from "./activations.model.ts";

type Pending =
  | { kind: "deactivate" | "release"; instance: Instance }
  | { kind: "accept"; instance: Instance; epoch: number };

type Reported = LicenseUsage["activations"];

interface Source {
  activations: Reported;
  isPending: boolean;
  error: unknown;
}

interface InstancesProps {
  licenseId: string;
  planId: string;
  productId: string;
  resellerId: string | null;
}

function WithUsage({ licenseId, planId, productId, resellerId }: InstancesProps) {
  const usage = useQuery(usageQuery(licenseId));
  return (
    <InstancesTable
      licenseId={licenseId}
      planId={planId}
      productId={productId}
      resellerId={resellerId}
      source={{ activations: usage.data?.activations ?? [], isPending: usage.isPending, error: usage.error }}
    />
  );
}

function WithoutUsage({ licenseId, planId, productId, resellerId }: InstancesProps) {
  const list = useAllItems(activationsQuery(licenseId));
  return (
    <InstancesTable
      licenseId={licenseId}
      planId={planId}
      productId={productId}
      resellerId={resellerId}
      source={{
        activations: list.items.map((item) => ({
          activationId: item.id,
          status: item.status,
          reportedAt: item.lastSeenAt,
          source: item.isOffline ? "offline" : "online",
          usage: {},
        })),
        isPending: !list.complete && !list.isError,
        error: list.error,
      }}
    />
  );
}

export function LicenseInstances({ licenseId, planId, productId, resellerId }: InstancesProps) {
  const canSeeUsage = useAllows("usage.license", productId);
  return canSeeUsage ? (
    <WithUsage licenseId={licenseId} planId={planId} productId={productId} resellerId={resellerId} />
  ) : (
    <WithoutUsage licenseId={licenseId} planId={planId} productId={productId} resellerId={resellerId} />
  );
}

function InstancesTable({
  licenseId,
  planId,
  productId,
  resellerId,
  source,
}: {
  licenseId: string;
  planId: string;
  productId: string;
  resellerId: string | null;
  source: Source;
}) {
  const { t } = useLingui();
  const isOwned = useOwnsRecord(resellerId);
  const canOperate = useCan("licenses:operate", "write", "mode", productId) && isOwned;
  const queryClient = useQueryClient();
  const plan = useQuery({ ...planQuery(planId), enabled: canOperate });
  const holdsPlace = plan.data ? plan.data.holdsPlaceUntilExpiry && plan.data.licensingModel !== "floating" : true;
  const usage = source;
  const events = useInfiniteQuery(eventsQuery({ ...NO_EVENT_FILTERS, licenseId, action: "activation.*" }));
  const [pending, setPending] = useState<Pending | null>(null);
  const instances = describeInstances(usage.activations, itemsOf(events.data));
  const run = useMutation({
    mutationFn: (action: Pending) => {
      const base = `/v1/activations/${action.instance.id}`;
      if (action.kind === "accept") {
        return api("POST", `${base}/accept-epoch`, { epoch: action.epoch });
      }
      return api("POST", `${base}/${action.kind === "deactivate" ? "deactivate" : "release-slot"}`);
    },
    onSuccess: async () => {
      setPending(null);
      await queryClient.invalidateQueries({ queryKey: LICENSES_KEY });
      await queryClient.invalidateQueries({ queryKey: ["events"] });
    },
  });
  const dialog = {
    deactivate: {
      title: t`Deactivate this instance?`,
      description: holdsPlace
        ? t`Use it when the machine is lost or gone. The plan holds its place until the document expires, so another instance can only take it then or when you release it; the instance, if it still runs, keeps its current document until it expires.`
        : t`Use it when the machine is lost or gone. The place frees up now; the instance, if it still runs, keeps its current document until it expires.`,
      confirm: t`Deactivate`,
    },
    release: {
      title: t`Release the place?`,
      description: t`The instance was deactivated but its document is still valid, so it holds a place. Release it only if you trust the customer removed it.`,
      confirm: t`Release place`,
    },
    accept: {
      title: t`Accept the new copy?`,
      description: t`Another copy reported a newer epoch, for example after a restore. Accepting makes it the active instance of this license.`,
      confirm: t`Accept new copy`,
    },
  };
  const current = pending ? dialog[pending.kind] : null;
  return (
    <>
      <Table label={t`Instances`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Instance</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th align="end">
              <Trans>Epoch</Trans>
            </Th>
            <Th>
              <Trans>Last report</Trans>
            </Th>
            <Th>
              <Trans>Usage</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={6}
            isLoading={usage.isPending}
            error={usage.error}
            isEmpty={instances.length === 0}
            emptyIcon={Server}
            emptyTitle={t`No instances yet`}
            emptyDescription={t`An instance appears when an app activates this license.`}
          />
          {instances.map((instance) => (
            <TableRow key={instance.id}>
              <Td className="break-words">
                <span className="font-medium">{instance.hostname ?? t`Unnamed instance`}</span>
                <code translate="no" className="block font-mono text-muted-foreground text-xs">
                  {instance.id}
                </code>
              </Td>
              <Td>
                <div className="flex flex-col items-start gap-1">
                  <Badge tone={instance.status === "active" ? "success" : "neutral"} hasGlyph>
                    {instance.status === "active" ? t`Active` : t`Deactivated`}
                  </Badge>
                  {instance.conflictEpoch !== null && (
                    <Badge tone="warning" hasGlyph>
                      <Trans>Newer copy found</Trans>
                    </Badge>
                  )}
                </div>
              </Td>
              <Td align="end">{instance.epoch ?? "-"}</Td>
              <Td className="whitespace-nowrap">
                {formatTimeOrNever(instance.reportedAt)}
                {instance.source && (
                  <span className="block text-muted-foreground text-xs">
                    {instance.source === "offline" ? t`Without network` : t`Online`}
                  </span>
                )}
              </Td>
              <Td className="text-xs">
                {Object.entries(instance.usage).length === 0
                  ? "-"
                  : Object.entries(instance.usage)
                      .map(([key, value]) => `${key}: ${value}`)
                      .join(", ")}
              </Td>
              <Td align="end" className="whitespace-nowrap">
                {canOperate && instance.conflictEpoch !== null && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setPending({ kind: "accept", instance, epoch: instance.conflictEpoch ?? 0 })}
                  >
                    <Trans>Accept new copy</Trans>
                  </Button>
                )}
                {canOperate && instance.status === "active" && (
                  <Button size="sm" variant="ghost" onClick={() => setPending({ kind: "deactivate", instance })}>
                    <Trans>Deactivate</Trans>
                  </Button>
                )}
                {canOperate && instance.status === "deactivated" && (
                  <Button size="sm" variant="ghost" onClick={() => setPending({ kind: "release", instance })}>
                    <Trans>Release place</Trans>
                  </Button>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <FormError error={events.error} />
      <ConfirmDialog
        open={pending !== null}
        onClose={() => {
          setPending(null);
          run.reset();
        }}
        title={current?.title ?? ""}
        description={current?.description}
        confirmLabel={current?.confirm ?? ""}
        onConfirm={() => pending && run.mutate(pending)}
        isPending={run.isPending}
        error={run.error}
      />
    </>
  );
}
