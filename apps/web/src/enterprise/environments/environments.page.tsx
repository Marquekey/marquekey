import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowLeftRight, Layers, Pencil } from "lucide-react";
import { useId, useState } from "react";
import { EnterpriseLockCard, useCapabilityGate } from "../../capabilities/capabilities.gate.tsx";
import { api } from "../../infra/api.ts";
import { useCan } from "../../infra/can.ts";
import { useMode } from "../../infra/mode.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { productsQuery } from "../../infra/product.queries.ts";
import { useProductScope, useVendorId } from "../../infra/product-scope.ts";
import { EditEnvironmentDialog, NewEnvironmentDialog } from "./environments.dialogs.tsx";
import { ENVIRONMENTS_KEY, type Environment, environmentHeaders, environmentsQuery } from "./environments.queries.ts";

export const route = "/developers/environments";

export const permission: Permission = "products:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Environments`,
  icon: Layers,
  capability: "products.environments",
};

function EnvironmentRow({ environment, isLocked }: { environment: Environment; isLocked: boolean }) {
  const { t } = useLingui();
  const [mode, setMode] = useMode();
  const queryClient = useQueryClient();
  const canManage = useCan("products:manage", "write", "live", environment.productId);
  const [isEditing, setIsEditing] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const archive = useMutation({
    mutationFn: () =>
      api(
        "POST",
        `/v1/environments/${environment.slug}/archive`,
        { productId: environment.productId },
        environmentHeaders(environment),
      ),
    onSuccess: async () => {
      setIsArchiving(false);
      await queryClient.invalidateQueries({ queryKey: ENVIRONMENTS_KEY });
    },
  });
  const isArchived = environment.archivedAt !== null;
  const actions: RowAction[] = [
    ...(mode === environment.mode
      ? []
      : [{ label: t`Switch to it`, icon: ArrowLeftRight, onSelect: () => setMode(environment.mode) }]),
    ...(canManage && !isArchived && !isLocked
      ? [{ label: t`Edit`, icon: Pencil, onSelect: () => setIsEditing(true) }]
      : []),
    ...(canManage && !isArchived
      ? [{ label: t`Archive`, icon: Archive, isDestructive: true, onSelect: () => setIsArchiving(true) }]
      : []),
  ];
  return (
    <TableRow>
      <Td>
        <span className="flex items-center gap-2 font-medium">
          <span aria-hidden="true" className="size-2.5 rounded-full" style={{ backgroundColor: environment.color }} />
          {environment.name}
        </span>
        <span className="block text-muted-foreground text-xs" translate="no">
          {environment.slug}
        </span>
      </Td>
      <Td>
        {isArchived ? (
          <Badge tone="neutral" hasGlyph>
            <Trans>Archived</Trans>
          </Badge>
        ) : (
          <Badge tone="success" hasGlyph>
            <Trans>Active</Trans>
          </Badge>
        )}
      </Td>
      <Td className="min-w-64">
        {environment.publicKey ? (
          <CopyField value={environment.publicKey} label={t`Copy the public key of ${environment.name}`} />
        ) : (
          <span className="text-muted-foreground text-sm">
            <Trans>No root key</Trans>
          </span>
        )}
      </Td>
      <Td align="end">
        <RowActions label={t`Actions for ${environment.name}`} actions={actions} />
        {isEditing && <EditEnvironmentDialog environment={environment} onClose={() => setIsEditing(false)} />}
        <ConfirmDialog
          open={isArchiving}
          onClose={() => setIsArchiving(false)}
          title={t`Archive ${environment.name}?`}
          description={t`It stops issuing documents and takes no more changes. Its data stays, and the documents it signed expire on their own. Its slug stays taken.`}
          confirmLabel={t`Archive environment`}
          onConfirm={() => archive.mutate()}
          isPending={archive.isPending}
          error={archive.error}
        />
      </Td>
    </TableRow>
  );
}

export function Page() {
  const { t } = useLingui();
  const pickerId = useId();
  const vendorId = useVendorId();
  const products = useQuery(productsQuery(vendorId));
  const gate = useCapabilityGate("products.environments");
  const environments = useQuery(environmentsQuery(vendorId));
  const scoped = useProductScope();
  const [chosen, setChosen] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const productId = chosen || scoped || products.data?.[0]?.id || "";
  const canManage = useCan("products:manage", "write", "live", productId || null);
  const isLocked = gate.isLocked;
  const rows = environments.data?.filter((environment) => environment.productId === productId) ?? [];
  const newButton =
    canManage && !isLocked && productId ? (
      <Button onClick={() => setIsCreating(true)}>
        <Trans>New environment</Trans>
      </Button>
    ) : null;
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Environments`}</title>
      <PageHeader
        icon={Layers}
        title={t`Environments`}
        description={t`Extra test modes such as staging, each with its own root, keys and data. A build with the live key rejects their documents.`}
        actions={newButton}
      />
      <EnterpriseLockCard capability="products.environments" feature={t`Environments`} />
      <FormError error={gate.error ?? products.error} />
      {(products.data?.length ?? 0) > 1 && (
        <div className="max-w-sm">
          <Field label={t`Product`} htmlFor={pickerId}>
            <Select id={pickerId} value={productId} onChange={(event) => setChosen(event.target.value)}>
              {products.data?.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
      {environments.data ? null : <LoadingOrError error={environments.error} />}
      {environments.data && rows.length === 0 && (
        <EmptyState
          icon={Layers}
          title={t`No environments in this product`}
          description={t`Create one to try a release with real keys and data, apart from test and live.`}
          action={newButton}
        />
      )}
      {rows.length > 0 && (
        <Table label={t`Environments`}>
          <TableHead>
            <tr>
              <Th>
                <Trans>Environment</Trans>
              </Th>
              <Th>
                <Trans>Status</Trans>
              </Th>
              <Th>
                <Trans>Public key</Trans>
              </Th>
              <Th align="end">
                <span className="sr-only">
                  <Trans>Actions</Trans>
                </span>
              </Th>
            </tr>
          </TableHead>
          <tbody>
            {rows.map((environment) => (
              <EnvironmentRow key={environment.slug} environment={environment} isLocked={isLocked} />
            ))}
          </tbody>
        </Table>
      )}
      <NewEnvironmentDialog open={isCreating} productId={productId} onClose={() => setIsCreating(false)} />
    </div>
  );
}
