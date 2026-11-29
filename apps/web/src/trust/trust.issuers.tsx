import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { ConfirmNameDialog, Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Textarea } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useReauth } from "../infra/reauth.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { type IssuerKey, issuersQuery, type Mode, type Trust } from "../products/products.queries.ts";
import { modePath, refreshTrust } from "./trust.queries.ts";

const STATUS_LABELS = {
  pending: msg`Waiting for its certificate`,
  active: msg`Active`,
  retired: msg`Retired`,
} as const;

const STATUS_TONES = { pending: "warning", active: "success", retired: "neutral" } as const;

interface IssuerChange {
  issuer: IssuerKey;
  request: string | null;
}

function useOwnerMutation<T, R>(action: (input: T) => Promise<R>) {
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: T) => withReauth(() => action(input)),
    onSuccess: () => refreshTrust(queryClient),
  });
}

function RequestToSign({ request }: { request: string }) {
  const { t } = useLingui();
  return (
    <SecretShownOnce
      label={t`Issuer request to sign in the root app`}
      value={request}
      description={
        <Trans>
          It is not a secret: it proves the server holds the new issuer key. Paste it in the root app, then install the
          certificate it returns.
        </Trans>
      }
    />
  );
}

function CertificateDialog({ kid, onClose }: { kid: string | null; onClose: () => void }) {
  const { t } = useLingui();
  const inputId = useId();
  const [certificate, setCertificate] = useState("");
  const install = useOwnerMutation(() =>
    api("POST", `/v1/issuers/${kid}/certificate`, { certificate: certificate.trim() }),
  );
  const close = () => {
    setCertificate("");
    install.reset();
    onClose();
  };
  return (
    <Dialog
      open={kid !== null}
      onClose={close}
      title={t`Install a certificate`}
      description={t`Paste the certificate the root app signed for ${kid ?? ""}.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          install.mutate(undefined, { onSuccess: close });
        }}
      >
        <Field label={t`Certificate`} htmlFor={inputId} error={fieldMessageOf(install.error, "certificate")}>
          <Textarea
            id={inputId}
            required
            rows={5}
            isCode
            autoComplete="off"
            value={certificate}
            onChange={(event) => setCertificate(event.target.value)}
          />
        </Field>
        <FormError error={install.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={install.isPending}>
            <Trans>Install the certificate</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function IssuerRow({
  issuer,
  isChain,
  isReadOnly,
  onRenewed,
  onInstall,
  onRevoke,
}: {
  issuer: IssuerKey;
  isChain: boolean;
  isReadOnly: boolean;
  onRenewed: (change: IssuerChange) => void;
  onInstall: (kid: string) => void;
  onRevoke: (kid: string) => void;
}) {
  const { i18n } = useLingui();
  const renew = useOwnerMutation(() => api<IssuerChange>("POST", `/v1/issuers/${issuer.kid}/renew`));
  const canChange = issuer.status !== "retired" && !isReadOnly;
  return (
    <TableRow>
      <Td>
        <code translate="no" className="break-all font-mono text-xs">
          {issuer.kid}
        </code>
      </Td>
      <Td>
        <Badge tone={issuer.revokedAt ? "destructive" : STATUS_TONES[issuer.status]} hasGlyph>
          {issuer.revokedAt ? <Trans>Revoked</Trans> : i18n._(STATUS_LABELS[issuer.status])}
        </Badge>
      </Td>
      <Td className="whitespace-nowrap">
        {issuer.current ? formatDate(issuer.current.exp) : <Trans>No certificate</Trans>}
        {issuer.next && (
          <span className="block text-muted-foreground text-xs">
            <Trans>Next from {formatDate(issuer.next.nbf)}</Trans>
          </span>
        )}
      </Td>
      <Td>
        <div className="flex flex-wrap justify-end gap-1">
          {canChange && isChain && (
            <Button size="sm" variant="ghost" onClick={() => onInstall(issuer.kid)}>
              <Trans>Install certificate</Trans>
            </Button>
          )}
          {canChange && (
            <Button
              size="sm"
              variant="ghost"
              isLoading={renew.isPending}
              onClick={() => renew.mutate(undefined, { onSuccess: onRenewed })}
            >
              <Trans>Renew</Trans>
            </Button>
          )}
          {!issuer.revokedAt && !isReadOnly && (
            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => onRevoke(issuer.kid)}>
              <Trans>Revoke</Trans>
            </Button>
          )}
        </div>
        <FormError error={renew.error} />
      </Td>
    </TableRow>
  );
}

function RevocationUpload({ productId, mode }: { productId: string; mode: Mode }) {
  const { t } = useLingui();
  const inputId = useId();
  const [revocation, setRevocation] = useState("");
  const upload = useOwnerMutation(() =>
    api("POST", `${modePath(productId, mode)}/revocations`, { revocation: revocation.trim() }),
  );
  return (
    <form
      className="flex flex-col gap-3 border-t pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        upload.mutate(undefined, { onSuccess: () => setRevocation("") });
      }}
    >
      <Field
        label={t`Revocation list signed in the root app`}
        htmlFor={inputId}
        error={fieldMessageOf(upload.error, "revocation")}
        hint={t`Instances receive it on their next refresh. It must keep every issuer that is still trusted.`}
      >
        <Textarea
          id={inputId}
          required
          rows={3}
          isCode
          autoComplete="off"
          value={revocation}
          onChange={(event) => setRevocation(event.target.value)}
        />
      </Field>
      <FormError error={upload.error} />
      <div>
        <Button type="submit" variant="outline" isLoading={upload.isPending}>
          <Trans>Upload the revocation list</Trans>
        </Button>
      </div>
    </form>
  );
}

export function RotateIssuerDialog({
  open,
  onClose,
  slug,
  isChain,
  isPending,
  error,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  slug: string;
  isChain: boolean;
  isPending: boolean;
  error: unknown;
  onConfirm: () => void;
}) {
  const { t } = useLingui();
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title={t`Rotate the issuer of ${slug}`}
      description={
        isChain
          ? t`The server creates a new issuer key and gives you a request to sign in the root app. The current issuer keeps signing until you install the new certificate.`
          : t`The server creates a new issuer key, certifies it with the root and signs new documents with it. Documents already issued stay valid.`
      }
      confirmLabel={t`Rotate the issuer`}
      isPending={isPending}
      error={error}
      onConfirm={onConfirm}
    />
  );
}

export function IssuersSection({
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
  const revokeId = useId();
  const issuers = useQuery({ ...issuersQuery(productId, mode), enabled: trust.root !== null });
  const [request, setRequest] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [isRotating, setIsRotating] = useState(false);
  const isChain = trust.trustMode === "chain";
  const showRequest = (change: IssuerChange) => setRequest(change.request);
  const rotate = useOwnerMutation(() => api<IssuerChange>("POST", `${modePath(productId, mode)}/issuers/rotate`));
  const revoke = useOwnerMutation((kid: string) => api("POST", `/v1/issuers/${kid}/revoke`));
  if (!trust.root) {
    return null;
  }
  const rows = issuers.data?.data ?? [];
  return (
    <ListCard
      title={t`Issuers`}
      description={
        isChain
          ? t`The server keeps the issuer keys. A new or renewed issuer waits until you install the certificate the root app signs.`
          : t`The server signs licenses with the active issuer. Rotating creates a new key and certifies it with the root.`
      }
      action={
        !isReadOnly && (
          <Button variant="outline" isLoading={rotate.isPending} onClick={() => setIsRotating(true)}>
            <Trans>Rotate issuer</Trans>
          </Button>
        )
      }
    >
      <FormError error={revoke.error} />
      {request && <RequestToSign request={request} />}
      <Table label={t`Issuer keys`}>
        <TableHead>
          <tr>
            <Th>{t`Issuer`}</Th>
            <Th>{t`Status`}</Th>
            <Th>{t`Certificate expires`}</Th>
            <Th>
              <span className="sr-only">{t`Actions`}</span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          {rows.map((issuer) => (
            <IssuerRow
              key={issuer.kid}
              issuer={issuer}
              isChain={isChain}
              isReadOnly={isReadOnly}
              onRenewed={showRequest}
              onInstall={setInstalling}
              onRevoke={setRevoking}
            />
          ))}
          <TableState
            columns={4}
            isLoading={issuers.isPending}
            error={issuers.error}
            isEmpty={rows.length === 0}
            emptyIcon={BadgeCheck}
            emptyTitle={t`No issuers yet`}
          />
        </tbody>
      </Table>
      {isChain && <RevocationUpload productId={productId} mode={mode} />}
      <CertificateDialog kid={installing} onClose={() => setInstalling(null)} />
      <RotateIssuerDialog
        open={isRotating}
        onClose={() => {
          setIsRotating(false);
          rotate.reset();
        }}
        slug={slug}
        isChain={isChain}
        isPending={rotate.isPending}
        error={rotate.error}
        onConfirm={() =>
          rotate.mutate(undefined, {
            onSuccess: (change) => {
              setIsRotating(false);
              showRequest(change);
            },
          })
        }
      />
      <ConfirmNameDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={t`Revoke ${revoking ?? ""}`}
        label={t`Type ${slug} to confirm`}
        inputId={revokeId}
        submitLabel={t`Revoke the issuer`}
        expected={slug}
        onConfirm={() => {
          if (revoking) {
            revoke.mutate(revoking);
          }
        }}
      >
        <p className="text-pretty text-sm">
          {isChain ? (
            <Trans>
              Revoke an issuer whose key leaked. Install the certificate of a new issuer first, then upload the
              revocation list the root app signs.
            </Trans>
          ) : (
            <Trans>
              Revoke an issuer whose key leaked. If it is the active one, a new issuer takes over first. Instances get
              documents from the new issuer on their next refresh.
            </Trans>
          )}
        </p>
      </ConfirmNameDialog>
    </ListCard>
  );
}
