import { Trans, useLingui } from "@lingui/react/macro";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { ConfirmNameDialog, Dialog } from "@marquekey/ui/dialog.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileKey, HardDrive, KeyRound, Server } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useReauth } from "../infra/reauth.tsx";
import type { Mode, Trust } from "../products/products.queries.ts";
import { downloadJson, readJsonFile } from "./trust.files.ts";
import { modePath, refreshTrust } from "./trust.queries.ts";

interface RootBackup {
  fileName: string;
  file: unknown;
}

function useTrustAction<T>(action: (input: T) => Promise<unknown>) {
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (input: T) => withReauth(() => action(input)),
    onSuccess: () => refreshTrust(queryClient),
  });
}

function CustodyPlace({
  icon: Icon,
  title,
  description,
  isCurrent,
}: {
  icon: typeof Server;
  title: ReactNode;
  description: ReactNode;
  isCurrent: boolean;
}) {
  return (
    <li
      aria-current={isCurrent ? "true" : undefined}
      className={cn(
        "flex flex-1 items-start gap-3 rounded-lg border p-3",
        isCurrent ? "border-ring bg-ring/8" : "border-dashed text-muted-foreground",
      )}
    >
      <Icon aria-hidden="true" className={cn("mt-0.5 size-5 shrink-0", isCurrent && "text-ring")} />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium text-sm">{title}</span>
        <span className="text-pretty text-xs">{description}</span>
      </span>
    </li>
  );
}

function CustodyStrip({ isChain }: { isChain: boolean }) {
  const { t } = useLingui();
  return (
    <ul aria-label={t`Where the private root key lives`} className="flex flex-col gap-2 sm:flex-row">
      <CustodyPlace
        icon={Server}
        isCurrent={!isChain}
        title={<Trans>On this server</Trans>}
        description={
          <Trans>Encrypted with the key encryption key. Rotating and renewing issuers takes one click.</Trans>
        }
      />
      <CustodyPlace
        icon={HardDrive}
        isCurrent={isChain}
        title={<Trans>In the root app</Trans>}
        description={
          <Trans>Only on the computer that runs marquekey-root. It signs every certificate and revocation list.</Trans>
        }
      />
    </ul>
  );
}

function RootFileDialog({
  open,
  onClose,
  title,
  description,
  submitLabel,
  isPending,
  error,
  onSubmit,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  submitLabel: ReactNode;
  isPending: boolean;
  error: unknown;
  onSubmit: (file: unknown) => void;
  children?: ReactNode;
}) {
  const { t } = useLingui();
  const inputId = useId();
  const [picked, setPicked] = useState<File | null>(null);
  const close = () => {
    setPicked(null);
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title={title} description={description}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (picked) {
            void readJsonFile(picked).then(onSubmit);
          }
        }}
      >
        {children}
        <Dropzone
          id={inputId}
          accept=".mkroot"
          icon={FileKey}
          title={<Trans>Choose the .mkroot file or drop it here</Trans>}
          ariaLabel={t`Root backup file`}
          file={picked}
          isRequired
          isPending={isPending}
          onFile={setPicked}
          onClear={() => setPicked(null)}
        />
        <FormError error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={isPending} disabled={!picked}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ChainSteps() {
  return (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
      <li>
        <Trans>Download a new backup of this root.</Trans>
      </li>
      <li>
        <Trans>Import it in the root app on an offline computer and check that it lists this root.</Trans>
      </li>
      <li>
        <Trans>Upload the same file here. The server deletes its copy and the root app signs from then on.</Trans>
      </li>
    </ol>
  );
}

type Opened = "chain" | "import" | "compromised" | null;

function RootActions({
  productId,
  slug,
  mode,
  trust,
  isReadOnly,
}: {
  productId: string;
  slug: string;
  mode: Mode;
  trust: Trust;
  isReadOnly: boolean;
}) {
  const { t } = useLingui();
  const path = modePath(productId, mode);
  const compromisedId = useId();
  const [opened, setOpened] = useState<Opened>(null);
  const backup = useTrustAction(async () => {
    const result = await api<RootBackup>("POST", `${path}/root/backup`);
    downloadJson(result.fileName, result.file);
  });
  const chain = useTrustAction((file: unknown) => api("POST", `${path}/root/chain`, { file }));
  const restore = useTrustAction((file: unknown) => api("POST", `${path}/root/import`, { file }));
  const compromised = useTrustAction(() => api("POST", `${path}/root/compromised`));
  const close = () => setOpened(null);
  const isSimple = trust.trustMode === "simple";
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {isSimple && (
          <>
            <Button variant="outline" isLoading={backup.isPending} onClick={() => backup.mutate(undefined)}>
              <Trans>Download backup</Trans>
            </Button>
            {!isEnvironmentMode(mode) && (
              <Button variant="outline" onClick={() => setOpened("chain")}>
                <Trans>Move to the root app</Trans>
              </Button>
            )}
            {!isReadOnly && (
              <Button variant="outline" onClick={() => setOpened("import")}>
                <Trans>Restore from a backup</Trans>
              </Button>
            )}
          </>
        )}
        {!isReadOnly && (
          <Button variant="outline" className="text-destructive" onClick={() => setOpened("compromised")}>
            <Trans>Mark as compromised</Trans>
          </Button>
        )}
      </div>
      <FormError error={backup.error ?? compromised.error} />
      <RootFileDialog
        open={opened === "chain"}
        onClose={close}
        title={t`Move the root to the root app`}
        description={t`The public key stays the same, so the apps you ship keep verifying. This cannot be undone from the dashboard.`}
        submitLabel={<Trans>Delete the server copy</Trans>}
        isPending={chain.isPending}
        error={chain.error}
        onSubmit={(file) => chain.mutate(file, { onSuccess: close })}
      >
        <ChainSteps />
      </RootFileDialog>
      <RootFileDialog
        open={opened === "import"}
        onClose={close}
        title={t`Restore the root from a backup`}
        description={t`Use it when the server can no longer open its copy, for example after losing the key encryption key.`}
        submitLabel={<Trans>Restore the root</Trans>}
        isPending={restore.isPending}
        error={restore.error}
        onSubmit={(file) => restore.mutate(file, { onSuccess: close })}
      />
      <ConfirmNameDialog
        open={opened === "compromised"}
        onClose={close}
        title={t`Mark the root as compromised`}
        label={t`Type ${slug} to confirm`}
        inputId={compromisedId}
        submitLabel={t`Mark as compromised`}
        expected={slug}
        onConfirm={() => compromised.mutate(undefined)}
      >
        <div className="flex flex-col gap-2 text-pretty text-sm">
          <p>
            <Trans>
              This mode stops signing right away and the server deletes its copy of the root. It never comes back.
            </Trans>
          </p>
          <p>
            <Trans>
              Then create a new root, publish a version of your app that accepts its public key next to the old one, and
              issue the licenses again. Documents signed by the old root keep verifying until they expire, unless you
              ship a version without its key.
            </Trans>
          </p>
          <p className="text-muted-foreground">
            <Trans>
              If you only lost the database or the key encryption key, do not do this: restore the backup of the
              instance or the .mkroot file instead.
            </Trans>
          </p>
        </div>
      </ConfirmNameDialog>
    </>
  );
}

function NoRoot({ productId, mode, isReadOnly }: { productId: string; mode: Mode; isReadOnly: boolean }) {
  const create = useTrustAction(() => api("POST", `${modePath(productId, mode)}/root`));
  if (isReadOnly) {
    return (
      <p className="text-pretty text-muted-foreground text-sm">
        <Trans>This environment has no root.</Trans>
      </p>
    );
  }
  if (isEnvironmentMode(mode)) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-pretty text-muted-foreground text-sm">
          <Trans>This environment has no root. Create one to sign its licenses again.</Trans>
        </p>
        <Button isLoading={create.isPending} onClick={() => create.mutate(undefined)}>
          <KeyRound aria-hidden="true" />
          <Trans>Create the environment root</Trans>
        </Button>
        <FormError error={create.error} />
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-pretty text-muted-foreground text-sm">
        {mode === "live" ? (
          <Trans>
            Live has no root yet. Create it when you are ready to sell: the server generates it, keeps it encrypted and
            certifies the first issuer.
          </Trans>
        ) : (
          <Trans>This mode has no root. Create one to sign test licenses again.</Trans>
        )}
      </p>
      <Button isLoading={create.isPending} onClick={() => create.mutate(undefined)}>
        <KeyRound aria-hidden="true" />
        {mode === "live" ? <Trans>Create the live root</Trans> : <Trans>Create the test root</Trans>}
      </Button>
      <FormError error={create.error} />
    </div>
  );
}

export function RootSection({
  productId,
  slug,
  mode,
  trust,
  isReadOnly = false,
}: {
  productId: string;
  slug: string;
  mode: Mode;
  trust: Trust;
  isReadOnly?: boolean;
}) {
  const { t } = useLingui();
  const root = trust.root;
  return (
    <ListCard
      title={t`Root`}
      description={t`The key your apps trust. It certifies the issuers that sign each license.`}
      action={
        root && (
          <Badge tone={trust.trustMode === "chain" ? "neutral" : "success"}>
            {trust.trustMode === "chain" ? <Trans>Chain of trust</Trans> : <Trans>Simple</Trans>}
          </Badge>
        )
      }
    >
      {root ? (
        <>
          {!isEnvironmentMode(mode) && <CustodyStrip isChain={trust.trustMode === "chain"} />}
          <CopyField value={root.publicKey} label={t`Copy the public key`} />
          <p className="text-muted-foreground text-xs">
            {root.backupDownloadedAt ? (
              <Trans>
                Created {formatDate(root.createdAt)}. Last backup downloaded {formatDate(root.backupDownloadedAt)}.
              </Trans>
            ) : (
              <Trans>Created {formatDate(root.createdAt)}. No backup downloaded yet.</Trans>
            )}
          </p>
          {trust.trustMode === "simple" && mode === "live" && !root.backupDownloadedAt && (
            <Notice tone="warning">
              <Trans>
                Download a backup and keep it offline. It is the second way back if the database, the .env and the
                recovery key are lost together.
              </Trans>
            </Notice>
          )}
          <RootActions productId={productId} slug={slug} mode={mode} trust={trust} isReadOnly={isReadOnly} />
        </>
      ) : (
        <NoRoot productId={productId} mode={mode} isReadOnly={isReadOnly} />
      )}
    </ListCard>
  );
}
