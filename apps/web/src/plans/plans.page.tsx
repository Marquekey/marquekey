import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Checkbox, FormError, Notice } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Layers } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { useAllows } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductNames } from "../infra/product-catalog.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { useTermLabels } from "./plans.labels.ts";
import { PLANS_KEY, type Plan, plansQuery } from "./plans.queries.ts";

export const route = "/plans";

export const permission: Permission = "plans:manage";

export const nav: NavEntry = { section: "products", label: msg`Plans`, icon: Layers };

function PlanActions({ plan, canCopy }: { plan: Plan; canCopy: boolean }) {
  const { t } = useLingui();
  const canManage = useAllows(plan.archivedAt ? "plans.unarchive" : "plans.archive", plan.productId);
  const canWriteLive = useAllows("plans.copyToLive", plan.productId);
  const [mode] = useMode();
  const [isArchiving, setIsArchiving] = useState(false);
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: PLANS_KEY });
  const archive = useMutation({
    mutationFn: () => api("POST", `/v1/plans/${plan.id}/${plan.archivedAt ? "unarchive" : "archive"}`),
    onSuccess: refresh,
  });
  const copy = useMutation({
    mutationFn: () => api("POST", `/v1/plans/${plan.id}/copy-to-live`),
    onSuccess: refresh,
  });
  return (
    <div className="flex flex-wrap justify-end gap-1">
      {canCopy && canWriteLive && !plan.isSystem && (
        <Button variant="ghost" size="sm" isLoading={copy.isPending} onClick={() => copy.mutate()}>
          {copy.isSuccess ? <Trans>Copied to live</Trans> : <Trans>Copy to live</Trans>}
        </Button>
      )}
      {canManage && !plan.isSystem && (
        <Button
          variant="ghost"
          size="sm"
          isLoading={archive.isPending}
          onClick={() => (mode === "live" && !plan.archivedAt ? setIsArchiving(true) : archive.mutate())}
        >
          {plan.archivedAt ? <Trans>Restore</Trans> : <Trans>Archive</Trans>}
        </Button>
      )}
      <ConfirmDialog
        open={isArchiving}
        onClose={() => setIsArchiving(false)}
        title={t`Archive this live plan?`}
        description={t`It stops being offered for new licenses. Existing licenses keep working.`}
        confirmLabel={t`Archive plan`}
        onConfirm={() => archive.mutate()}
      />
      <FormError error={copy.error ?? archive.error} />
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const productId = useProductScope();
  const [showArchived, setShowArchived] = useState(false);
  const plans = useInfiniteQuery(plansQuery(productId, showArchived));
  const productName = useProductNames();
  const termLabels = useTermLabels();
  const items = itemsOf(plans.data);
  const canManage = useAllows("plans.create");
  return (
    <>
      <title>{t`Plans`}</title>
      <PageHeader
        icon={Layers}
        title={t`Plans`}
        description={t`A plan is a bundle of features, limits and terms. Licenses start from a plan and can differ from it.`}
        actions={
          <>
            <Checkbox
              label={t`Show archived`}
              checked={showArchived}
              onChange={(event) => setShowArchived(event.target.checked)}
            />
            {canManage && (
              <LinkButton to="/plans/new">
                <Trans>New plan</Trans>
              </LinkButton>
            )}
          </>
        }
      />
      {mode === "test" && (
        <div className="mb-4">
          <Notice tone="info">
            <Trans>Plans are per mode. Build and try them here, then copy a plan to live when it is ready.</Trans>
          </Notice>
        </div>
      )}
      <Table label={t`Plans`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Product</Trans>
            </Th>
            <Th>
              <Trans>Term</Trans>
            </Th>
            <Th align="end">
              <Trans>Activations</Trans>
            </Th>
            <Th>
              <Trans>Features</Trans>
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
            isLoading={plans.isPending}
            error={plans.error}
            isEmpty={items.length === 0}
            emptyIcon={Layers}
            emptyTitle={t`No plans in this mode`}
            emptyDescription={t`Create a plan to start issuing licenses.`}
          />
          {items.map((plan) => (
            <TableRow key={plan.id}>
              <Td className="break-words font-medium">
                <Link to={`/plans/${plan.id}`} className="underline-offset-4 hover:underline">
                  {plan.name}
                </Link>
                <code translate="no" className="ml-2 font-mono text-muted-foreground text-xs">
                  {plan.slug}
                </code>
                {plan.isSystem && (
                  <Badge tone="neutral" className="ml-2">
                    <Trans>System</Trans>
                  </Badge>
                )}
                {plan.licensingModel === "floating" && (
                  <Badge tone="neutral" className="ml-2">
                    <Trans>Floating</Trans>
                  </Badge>
                )}
                {plan.archivedAt && (
                  <Badge tone="neutral" className="ml-2">
                    <Trans>Archived</Trans>
                  </Badge>
                )}
              </Td>
              <Td>{productName(plan.productId)}</Td>
              <Td>{termLabels[plan.termDefault]}</Td>
              <Td align="end">{plan.maxActivations}</Td>
              <Td className="text-muted-foreground text-xs">
                {plan.wildcard
                  ? t`All sellable features`
                  : plural(plan.features.length, { one: "# feature", other: "# features" })}
              </Td>
              <Td align="end">
                <PlanActions plan={plan} canCopy={mode === "test" && plan.archivedAt === null} />
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={plans} />
    </>
  );
}
