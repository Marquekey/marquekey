import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatBytes, formatTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DatabaseBackup } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { DestinationsSection } from "./backups.destinations.tsx";
import {
  backupsQuery,
  type InstanceBackup,
  isActive,
  pendingRestoreQuery,
  QUERY_KEYS,
  recoveryKeyQuery,
  summaryQuery,
} from "./backups.queries.ts";
import { RecoveryKeyDialog } from "./backups.recovery-dialog.tsx";
import { VerifyBackupSection } from "./backups.verify.tsx";

const REFRESH_WHILE_ACTIVE_MS = 5_000;

const STATUS_LABELS = {
  queued: msg`Queued`,
  running: msg`Running`,
  ok: msg`Done`,
  failed: msg`Failed`,
  canceled: msg`Canceled`,
  expired: msg`Expired`,
} as const;

const STATUS_TONES = {
  queued: "warning",
  running: "warning",
  ok: "success",
  failed: "destructive",
  canceled: "neutral",
  expired: "neutral",
} as const;

export const route = "/organization/backups";

export const nav: NavEntry = {
  section: "organization",
  label: msg`Backups`,
  icon: DatabaseBackup,
  isOperatorOnly: true,
};

function RestoreReview() {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const pending = useQuery(pendingRestoreQuery);
  const confirm = useMutation({
    mutationFn: (id: string) => withReauth(() => api("POST", `/v1/restores/${id}/trust-review`)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: pendingRestoreQuery.queryKey }),
  });
  const restore = pending.data?.restore;
  if (!restore) {
    return null;
  }
  return (
    <section
      aria-label={t`Review of the chain of trust`}
      className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/8 p-4 text-sm"
    >
      <h2 className="font-semibold">
        <Trans>Signing is paused after the restore</Trans>
      </h2>
      <p>
        <Trans>
          This instance came back from a backup of {formatTime(restore.backupCreatedAt)}. Licenses and activations
          created after that moment are gone, and no document is signed until you confirm the chain of trust. If you
          revoked or rotated an issuer after the backup, do it again first.
        </Trans>
      </p>
      <FormError error={confirm.error} />
      <div>
        <Button size="sm" isLoading={confirm.isPending} onClick={() => confirm.mutate(restore.id)}>
          <Trans>Confirm the chain of trust and resume signing</Trans>
        </Button>
      </div>
    </section>
  );
}

function RecoveryKeySection() {
  const { t } = useLingui();
  const key = useQuery(recoveryKeyQuery);
  const [isOpen, setIsOpen] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const hasKey = Boolean(key.data?.fingerprint);
  return (
    <FormSection
      title={t`Recovery key`}
      description={t`Every backup and the .env inside it are encrypted to this key. Keep the key file outside this server.`}
    >
      <FormError error={key.error} />
      {key.data && !hasKey && (
        <Notice tone="warning">
          <Trans>There is no recovery key yet, so the instance does not back up. Create one now.</Trans>
        </Notice>
      )}
      {hasKey && (
        <p className="text-sm">
          <Trans>
            Fingerprint{" "}
            <code translate="no" className="break-all font-mono text-xs">
              {key.data?.fingerprint}
            </code>
            , saved {formatTime(key.data?.createdAt)}.
          </Trans>
        </p>
      )}
      <div>
        <Button variant={hasKey ? "outline" : "default"} onClick={() => setIsOpen(true)}>
          {hasKey ? <Trans>Replace the recovery key</Trans> : <Trans>Create the recovery key</Trans>}
        </Button>
      </div>
      {hasKey && (
        <p className="text-muted-foreground text-xs">
          <Trans>Backups made with an earlier key still need that earlier key to be restored.</Trans>
        </p>
      )}
      {isSaved && (
        <Notice>
          <Trans>The new key is saved. Back up now, then check the key against that backup below.</Trans>
        </Notice>
      )}
      {isOpen && (
        <RecoveryKeyDialog
          onClose={() => setIsOpen(false)}
          onSaved={() => {
            setIsOpen(false);
            setIsSaved(true);
          }}
        />
      )}
    </FormSection>
  );
}

function StatusBadge({ backup }: { backup: InstanceBackup }) {
  const { i18n } = useLingui();
  return (
    <Badge tone={STATUS_TONES[backup.status]} hasGlyph isInProgress={isActive(backup)}>
      {i18n._(STATUS_LABELS[backup.status])}
    </Badge>
  );
}

function Copies({ backup }: { backup: InstanceBackup }) {
  const { t } = useLingui();
  if (backup.copies.length === 0) {
    return backup.status === "ok" ? (
      <span className="text-muted-foreground">{backup.hasLocalCopy ? t`On this server only` : t`No copies`}</span>
    ) : null;
  }
  return (
    <ul className="flex flex-col gap-1">
      {backup.copies.map((copy) => (
        <li key={copy.destinationId} className="flex flex-wrap items-center gap-1.5">
          <span className="break-words">{copy.destinationName ?? t`Deleted destination`}</span>
          {copy.status === "ok" && <Badge tone="success">{t`Copied`}</Badge>}
          {copy.status === "failed" && (
            <Badge tone="destructive" title={copy.failureMessage ?? undefined}>
              {t`Copy failed`}
            </Badge>
          )}
          {(copy.status === "pending" || copy.status === "running") && (
            <Badge tone="warning" isInProgress>
              {t`Copying`}
            </Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

function BackupsSection() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const backups = useInfiniteQuery({
    ...backupsQuery,
    refetchInterval: (query) => (itemsOf(query.state.data).some(isActive) ? REFRESH_WHILE_ACTIVE_MS : false),
  });
  const summaryResult = useQuery(summaryQuery);
  const create = useMutation({
    mutationFn: () => api<InstanceBackup>("POST", "/v1/backups"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEYS.backups }),
  });
  const summary = summaryResult.data;
  const items = itemsOf(backups.data);
  const isBusy = summary?.isBackingUp ?? items.some(isActive);
  return (
    <FormSection
      title={t`Backups`}
      description={
        summary?.nextRunAt
          ? t`Next backup ${formatTime(summary.nextRunAt)}. The server keeps the last ${summary.retentionCount}.`
          : t`Backups start once the recovery key is saved.`
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() => create.mutate()}
          isLoading={create.isPending}
          disabled={!summary?.hasRecoveryKey || isBusy}
        >
          <Trans>Back up now</Trans>
        </Button>
        <span className="text-muted-foreground text-xs">
          <Trans>
            On the server: <code translate="no">sudo marquekey-admin backup now</code>
          </Trans>
        </span>
      </div>
      <FormError error={create.error} />
      <Table label={t`Backups of the instance`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Started</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>Size</Trans>
            </Th>
            <Th>
              <Trans>Copies</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={4}
            isLoading={backups.isPending}
            error={backups.error}
            isEmpty={items.length === 0}
            emptyIcon={DatabaseBackup}
            emptyTitle={t`No backups yet`}
          />
          {items.map((backup) => (
            <TableRow key={backup.id}>
              <Td className="whitespace-nowrap">
                <span className="block">{formatTime(backup.queuedAt)}</span>
                <code translate="no" className="font-mono text-muted-foreground text-xs">
                  {backup.id}
                </code>
              </Td>
              <Td>
                <div className="flex flex-col items-start gap-1">
                  <StatusBadge backup={backup} />
                  {backup.failureMessage && (
                    <span className="break-words text-destructive text-xs">{backup.failureMessage}</span>
                  )}
                  {backup.isFromRetiredKey && (
                    <span className="text-muted-foreground text-xs">{t`Needs the earlier recovery key`}</span>
                  )}
                </div>
              </Td>
              <Td className="whitespace-nowrap tabular-nums">{formatBytes(backup.sizeBytes)}</Td>
              <Td className="text-sm">
                <Copies backup={backup} />
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={backups} />
      <p className="text-muted-foreground text-xs">
        <Trans>
          To restore on a clean server, run{" "}
          <code translate="no">sudo sh install.sh restore &lt;backup file&gt; --recovery-key &lt;key file&gt;</code>.
        </Trans>
      </p>
    </FormSection>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <title>{t`Backups`}</title>
      <PageHeader
        icon={DatabaseBackup}
        title={t`Backups`}
        description={t`Encrypted backups of the whole instance and where they are copied.`}
      />
      <RestoreReview />
      <RecoveryKeySection />
      <BackupsSection />
      <VerifyBackupSection />
      <DestinationsSection />
    </div>
  );
}
