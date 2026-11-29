import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@marquekey/ui/card.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDateTime, formatNumber } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useQuery } from "@tanstack/react-query";
import { Check, Network, X } from "lucide-react";
import type { ReactNode } from "react";
import { EnterpriseGate } from "../../capabilities/capabilities.gate.tsx";
import type { NavEntry } from "../../infra/pages.ts";
import { type HaCheck, type HaRole, haCheckQuery, haNodesQuery } from "./ha.queries.ts";

export const route = "/organization/high-availability";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`High availability`,
  icon: Network,
  isOperatorOnly: true,
  capability: "instance.ha",
};

function Requirement({ isMet, label, detail }: { isMet: boolean; label: string; detail?: ReactNode }) {
  return (
    <li className="flex items-start gap-3 py-2">
      <span
        aria-hidden="true"
        className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full ${isMet ? "bg-success/12 text-success" : "bg-destructive/12 text-destructive"}`}
      >
        {isMet ? <Check className="size-3.5" /> : <X className="size-3.5" />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-sm">{label}</span>
        {detail && <span className="text-muted-foreground text-xs tabular-nums">{detail}</span>}
        <span className="sr-only">{isMet ? <Trans>Met</Trans> : <Trans>Not met</Trans>}</span>
      </span>
    </li>
  );
}

function FailoverCheck({ check }: { check: HaCheck }) {
  const { t } = useLingui();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Failover check</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div>
          <Badge tone={check.isHealthy ? "success" : "destructive"} hasGlyph>
            {check.isHealthy ? t`Ready to fail over` : t`Not ready`}
          </Badge>
        </div>
        <ul className="divide-y">
          <Requirement
            isMet={check.liveApiNodes >= check.requiredApiNodes}
            label={t`API nodes alive`}
            detail={t`${formatNumber(check.liveApiNodes)} of ${formatNumber(check.requiredApiNodes)} required`}
          />
          <Requirement
            isMet={check.liveWorkerNodes >= check.requiredWorkerNodes}
            label={t`Worker nodes alive`}
            detail={t`${formatNumber(check.liveWorkerNodes)} of ${formatNumber(check.requiredWorkerNodes)} required`}
          />
          <Requirement isMet={check.isDatabaseWritable} label={t`The database accepts writes`} />
          <Requirement
            isMet={check.areBackupsCurrent}
            label={t`Backups are current`}
            detail={check.lastBackupAt ? t`Last backup ${formatDateTime(check.lastBackupAt)}` : t`No backup yet`}
          />
        </ul>
      </CardContent>
    </Card>
  );
}

function Nodes() {
  const { t } = useLingui();
  const nodes = useQuery(haNodesQuery);
  const items = nodes.data ?? [];
  const roleLabels: Record<HaRole, string> = { api: t`API`, worker: t`Worker` };
  const versions = new Set(items.map((node) => node.version));
  return (
    <section className="flex flex-col gap-3" aria-labelledby="ha-nodes">
      <h2 id="ha-nodes" className="font-semibold text-base">
        <Trans>Nodes</Trans>
      </h2>
      {versions.size > 1 && (
        <Notice tone="warning">
          <Trans>The nodes run different versions. Update every node to the same version.</Trans>
        </Notice>
      )}
      <Table label={t`Nodes`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Node</Trans>
            </Th>
            <Th>
              <Trans>Roles</Trans>
            </Th>
            <Th>
              <Trans>Version</Trans>
            </Th>
            <Th>
              <Trans>Started</Trans>
            </Th>
            <Th>
              <Trans>Last seen</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={5}
            isLoading={nodes.isPending}
            error={nodes.error}
            isEmpty={items.length === 0}
            emptyIcon={Network}
            emptyTitle={t`No nodes have reported yet`}
            emptyDescription={t`Run the join check on a new node before you start it, so it joins the live ones.`}
          />
          {items.map((node) => (
            <TableRow key={node.id}>
              <Td>
                <span className="block break-all font-medium" translate="no">
                  {node.hostname}
                </span>
                {node.isStale && (
                  <Badge tone="destructive" hasGlyph>
                    {t`Silent`}
                  </Badge>
                )}
              </Td>
              <Td className="text-sm">{node.roles.map((role) => roleLabels[role]).join(", ")}</Td>
              <Td className="text-sm tabular-nums" translate="no">
                {node.version}
              </Td>
              <Td className="text-muted-foreground text-sm tabular-nums">{formatDateTime(node.startedAt)}</Td>
              <Td className="text-muted-foreground text-sm tabular-nums">{formatDateTime(node.lastSeenAt)}</Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
    </section>
  );
}

function Panel() {
  const check = useQuery(haCheckQuery);
  return (
    <div className="flex flex-col gap-6">
      <FormError error={check.error} />
      {check.data && <FailoverCheck check={check.data} />}
      <Nodes />
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-6">
      <title>{t`High availability`}</title>
      <PageHeader
        icon={Network}
        title={t`High availability`}
        description={t`The nodes of this instance and whether it can fail over without losing signatures or activations.`}
      />
      <EnterpriseGate capability="instance.ha" feature={t`High availability`}>
        <Panel />
      </EnterpriseGate>
    </div>
  );
}
