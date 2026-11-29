import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatBytes, formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleSlash, FilePlus2, Package, Pencil, Rocket } from "lucide-react";
import { useState } from "react";
import { EnterpriseLockCard, useCapabilityGate } from "../capabilities/capabilities.gate.tsx";
import { api } from "../infra/api.ts";
import { useAllows, useCan } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { productsQuery } from "../infra/product.queries.ts";
import { useProductScope, useVendorId } from "../infra/product-scope.ts";
import { AddFileDialog, ReleaseDialog, StorageCard, YankDialog } from "./artifacts.dialogs.tsx";
import { ARTIFACTS_KEY, type Artifact, type ArtifactStatus, artifactsQuery } from "./artifacts.queries.ts";

export const route = "/products/releases";

export const permission: Permission = "artifacts:manage";

export const nav: NavEntry = {
  section: "products",
  label: msg`Releases`,
  icon: Package,
  capability: "distribution.artifacts",
};

function StatusBadge({ status }: { status: ArtifactStatus }) {
  const { t } = useLingui();
  if (status === "published") {
    return (
      <Badge tone="success" hasGlyph>
        {t`Published`}
      </Badge>
    );
  }
  if (status === "yanked") {
    return (
      <Badge tone="destructive" hasGlyph>
        {t`Withdrawn`}
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" hasGlyph>
      {t`Draft`}
    </Badge>
  );
}

function AccessSummary({ artifact }: { artifact: Artifact }) {
  const { t } = useLingui();
  const { access } = artifact;
  if (access.public) {
    return <span>{t`Anyone, no license`}</span>;
  }
  const parts = [
    access.states.map((state) => ({ valid: t`valid`, grace: t`grace`, expired: t`expired` })[state]).join(", "),
    access.plans.length > 0 ? plural(access.plans.length, { one: "# plan", other: "# plans" }) : null,
    access.features.length > 0 ? plural(access.features.length, { one: "# feature", other: "# features" }) : null,
    access.includeTrials ? t`trials` : null,
  ];
  return <span>{parts.filter(Boolean).join(" · ")}</span>;
}

function ReleaseRow({
  artifact,
  productName,
  onEdit,
  onAddFile,
  onYank,
  isLocked,
}: {
  isLocked: boolean;
  artifact: Artifact;
  productName: string;
  onEdit: () => void;
  onAddFile: () => void;
  onYank: () => void;
}) {
  const { t } = useLingui();
  const canManage = useCan("artifacts:manage", "write", "mode", artifact.productId);
  const queryClient = useQueryClient();
  const publish = useMutation({
    mutationFn: () => api("POST", `/v1/artifacts/${artifact.id}/publish`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ARTIFACTS_KEY }),
  });
  const total = artifact.files.reduce((sum, file) => sum + file.size, 0);
  const actions: RowAction[] =
    canManage && !isLocked && artifact.status !== "yanked"
      ? [
          { label: t`Edit`, icon: Pencil, onSelect: onEdit },
          { label: t`Add a file`, icon: FilePlus2, onSelect: onAddFile },
          ...(artifact.status === "draft"
            ? [{ label: t`Publish`, icon: Rocket, onSelect: () => publish.mutate() }]
            : [{ label: t`Withdraw`, icon: CircleSlash, isDestructive: true, onSelect: onYank }]),
        ]
      : [];
  return (
    <TableRow>
      <Td className="break-words font-medium">
        {artifact.name}
        <code translate="no" className="ml-2 font-mono text-muted-foreground text-xs">
          {artifact.version}
        </code>
        <Badge tone="outline" className="ml-2">
          {artifact.channel}
        </Badge>
        <FormError error={publish.error} />
        {artifact.yankReason && <p className="mt-1 font-normal text-muted-foreground text-xs">{artifact.yankReason}</p>}
      </Td>
      <Td>{productName}</Td>
      <Td>
        <StatusBadge status={artifact.status} />
      </Td>
      <Td className="text-muted-foreground text-xs">
        {artifact.files.length === 0
          ? t`No files`
          : `${plural(artifact.files.length, { one: "# file", other: "# files" })} · ${formatBytes(total)}`}
      </Td>
      <Td className="text-muted-foreground text-xs">
        <AccessSummary artifact={artifact} />
      </Td>
      <Td className="text-muted-foreground text-xs">
        {artifact.publishedAt ? formatDate(artifact.publishedAt) : t`Not published`}
      </Td>
      <Td align="end">
        {actions.length > 0 && (
          <RowActions label={t`Actions for ${artifact.name} ${artifact.version}`} actions={actions} />
        )}
      </Td>
    </TableRow>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const vendorId = useVendorId();
  const productId = useProductScope();
  const canManage = useCan("artifacts:manage");
  const canReadStorage = useAllows("artifactStorage.get");
  const isLocked = useCapabilityGate("distribution.artifacts").isLocked;
  const releases = useInfiniteQuery(artifactsQuery(mode, productId));
  const products = useQuery(productsQuery(vendorId));
  const items = itemsOf(releases.data);
  const [editing, setEditing] = useState<Artifact | null | undefined>(undefined);
  const [addingTo, setAddingTo] = useState<Artifact | null>(null);
  const [yanking, setYanking] = useState<Artifact | null>(null);
  const productName = (id: string) => products.data?.find((product) => product.id === id)?.name ?? id;
  return (
    <>
      <title>{t`Releases`}</title>
      <PageHeader
        icon={Package}
        title={t`Releases`}
        description={t`Files you ship to your customers, with the licenses that may download them. Each mode has its own releases.`}
        actions={
          canManage &&
          !isLocked && (
            <Button onClick={() => setEditing(null)}>
              <Trans>New release</Trans>
            </Button>
          )
        }
      />
      <div className="mb-4 flex flex-col gap-4">
        <EnterpriseLockCard capability="distribution.artifacts" feature={t`Releases`} />
        {canReadStorage && <StorageCard />}
        {mode === "test" && (
          <Notice tone="info">
            <Trans>Test releases are removed with the rest of the test data. Live releases are never touched.</Trans>
          </Notice>
        )}
      </div>
      <Table label={t`Releases`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Release</Trans>
            </Th>
            <Th>
              <Trans>Product</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>Files</Trans>
            </Th>
            <Th>
              <Trans>Who can download</Trans>
            </Th>
            <Th>
              <Trans>Published</Trans>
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
            columns={7}
            isLoading={releases.isPending}
            error={releases.error}
            isEmpty={items.length === 0}
            emptyIcon={Package}
            emptyTitle={t`No releases in this mode`}
            emptyDescription={t`Create a release, add its files and publish it to let licensed customers download it.`}
          />
          {items.map((artifact) => (
            <ReleaseRow
              key={artifact.id}
              artifact={artifact}
              productName={productName(artifact.productId)}
              onEdit={() => setEditing(artifact)}
              onAddFile={() => setAddingTo(artifact)}
              onYank={() => setYanking(artifact)}
              isLocked={isLocked}
            />
          ))}
        </tbody>
      </Table>
      <LoadMore list={releases} />
      <ReleaseDialog release={editing ?? null} open={editing !== undefined} onClose={() => setEditing(undefined)} />
      <AddFileDialog release={addingTo} onClose={() => setAddingTo(null)} />
      <YankDialog release={yanking} onClose={() => setYanking(null)} />
    </>
  );
}
