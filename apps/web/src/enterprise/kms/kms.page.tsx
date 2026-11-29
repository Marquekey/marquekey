import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, HardDrive, Plug } from "lucide-react";
import { useState } from "react";
import { EnterpriseGate, useCapabilityGate } from "../../capabilities/capabilities.gate.tsx";
import { api } from "../../infra/api.ts";
import { useCan } from "../../infra/can.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { useReauth } from "../../infra/reauth.tsx";
import { NewKmsKeyDialog, useProviderLabels, usePurposeLabels } from "./kms.dialogs.tsx";
import { KMS_KEYS_KEY, type KmsKey, type KmsStatus, kmsKeysQuery, retireKmsKey } from "./kms.queries.ts";

export const route = "/developers/kms-keys";

export const permission: Permission = "roots:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`KMS and HSM keys`,
  icon: HardDrive,
  capability: "trust.kms",
};

const STATUS_TONES = { active: "success", failing: "destructive", retired: "neutral" } as const;

function useStatusLabels(): Record<KmsStatus, string> {
  const { t } = useLingui();
  return { active: t`Active`, failing: t`Failing`, retired: t`Retired` };
}

function KeyRow({ kmsKey }: { kmsKey: KmsKey }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const canManage = useCan("roots:manage", "write", "live");
  const providers = useProviderLabels();
  const purposes = usePurposeLabels();
  const statuses = useStatusLabels();
  const withReauth = useReauth();
  const [isRemoving, setIsRemoving] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: KMS_KEYS_KEY });
  const check = useMutation({
    mutationFn: () => api<{ isWorking: boolean }>("POST", `/v1/kms-keys/${kmsKey.id}/test`),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => retireKmsKey(withReauth, kmsKey.id),
    onSuccess: async () => {
      setIsRemoving(false);
      await refresh();
    },
  });
  const isRetired = kmsKey.status === "retired";
  const actions: RowAction[] =
    canManage && !isRetired
      ? [
          { label: t`Test the connection`, icon: Plug, onSelect: () => check.mutate() },
          { label: t`Remove`, icon: Ban, isDestructive: true, onSelect: () => setIsRemoving(true) },
        ]
      : [];
  return (
    <TableRow>
      <Td>
        <span className="block text-muted-foreground text-xs">{providers[kmsKey.provider]}</span>
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-sm">
          <dt className="text-muted-foreground" translate="no">
            <Trans>ML-DSA-65</Trans>
          </dt>
          <dd className="break-all font-medium" translate="no">
            {kmsKey.mldsaKeyRef}
          </dd>
          <dt className="text-muted-foreground" translate="no">
            <Trans>Ed25519</Trans>
          </dt>
          <dd className="break-all font-medium" translate="no">
            {kmsKey.ed25519KeyRef}
          </dd>
        </dl>
        <FormError error={check.error} />
        {check.data && !check.data.isWorking && (
          <p role="alert" className="text-destructive text-xs">
            <Trans>The provider did not answer a signing test. Existing documents keep working.</Trans>
          </p>
        )}
      </Td>
      <Td className="text-sm">{purposes[kmsKey.purpose]}</Td>
      <Td>
        <Badge tone={STATUS_TONES[kmsKey.status]} hasGlyph>
          {statuses[kmsKey.status]}
        </Badge>
      </Td>
      <Td>
        <span className="inline-flex items-center gap-1">
          <code translate="no" title={kmsKey.publicKey} className="max-w-28 truncate font-mono text-xs">
            {kmsKey.publicKey}
          </code>
          <CopyButton value={kmsKey.publicKey} label={t`Copy the public key`} />
        </span>
      </Td>
      <Td className="text-muted-foreground text-sm tabular-nums">{formatDateTime(kmsKey.createdAt)}</Td>
      <Td align="end">
        <RowActions label={t`Actions for ${kmsKey.mldsaKeyRef}`} actions={actions} />
        <ConfirmDialog
          open={isRemoving}
          onClose={() => setIsRemoving(false)}
          title={t`Remove the key pair ${kmsKey.mldsaKeyRef}?`}
          description={t`Marquekey stops using both keys for new signatures. If something still signs with them, the removal is refused.`}
          confirmLabel={t`Remove key`}
          onConfirm={() => remove.mutate()}
          isPending={remove.isPending}
          error={remove.error}
        />
      </Td>
    </TableRow>
  );
}

function Keys() {
  const { t } = useLingui();
  const keys = useQuery(kmsKeysQuery);
  const items = keys.data ?? [];
  return (
    <Table label={t`KMS and HSM keys`}>
      <TableHead>
        <tr>
          <Th>
            <Trans>Key</Trans>
          </Th>
          <Th>
            <Trans>Used for</Trans>
          </Th>
          <Th>
            <Trans>Status</Trans>
          </Th>
          <Th>
            <Trans>Public key</Trans>
          </Th>
          <Th>
            <Trans>Added</Trans>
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
          isLoading={keys.isPending}
          error={keys.error}
          isEmpty={items.length === 0}
          emptyIcon={HardDrive}
          emptyTitle={t`No keys in a KMS yet`}
          emptyDescription={t`Keep the private key of an issuer, of distribution brands or of a root in your own KMS or HSM. Marquekey only asks it to sign.`}
        />
        {items.map((kmsKey) => (
          <KeyRow key={kmsKey.id} kmsKey={kmsKey} />
        ))}
      </tbody>
    </Table>
  );
}

export function Page() {
  const { t } = useLingui();
  const canManage = useCan("roots:manage", "write", "live");
  const [isAdding, setIsAdding] = useState(false);
  const isLocked = useCapabilityGate("trust.kms").isLocked;
  return (
    <div className="flex flex-col gap-6">
      <title>{t`KMS and HSM keys`}</title>
      <PageHeader
        icon={HardDrive}
        title={t`KMS and HSM keys`}
        description={t`Private keys that never leave your KMS or HSM. Marquekey sends each signature to it.`}
        actions={
          canManage && !isLocked ? (
            <Button onClick={() => setIsAdding(true)}>
              <Trans>Add a key</Trans>
            </Button>
          ) : null
        }
      />
      <EnterpriseGate
        capability="trust.kms"
        feature={t`Keys in a KMS or HSM`}
        lockedNotice={
          <Trans>
            Without the license you cannot add keys. Signatures, refreshes and activations that use the keys you have
            keep working.
          </Trans>
        }
      >
        <Keys />
      </EnterpriseGate>
      <NewKmsKeyDialog open={isAdding} onClose={() => setIsAdding(false)} />
    </div>
  );
}
