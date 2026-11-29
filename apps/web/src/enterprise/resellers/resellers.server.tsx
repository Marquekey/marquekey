import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, FileUp, KeyRound } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../../infra/api.ts";
import { useAllows } from "../../infra/can.ts";
import { downloadFile } from "../../infra/download.ts";
import { useReauth } from "../../infra/reauth.tsx";
import { SecretShownOnce } from "../../infra/secret-shown-once.tsx";
import { RESELLERS_KEY, type Reseller } from "./resellers.queries.ts";

const FILE_TYPES = ".jwt,.txt,application/jwt,text/plain";
const TOKEN_TYPE = "application/jwt";

interface IssuerChange {
  issuer: { kid: string; status: string };
  request: string | null;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0">
      <h3 className="font-medium text-sm">{title}</h3>
      {children}
    </section>
  );
}

function RequestSection({ reseller, onChange }: { reseller: Reseller; onChange: (change: IssuerChange) => void }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const fileId = useId();
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: async (chosen: File) =>
      withReauth(async () =>
        api<IssuerChange>("POST", `/v1/resellers/${reseller.id}/csr`, { request: (await chosen.text()).trim() }),
      ),
    onSuccess: async (change) => {
      onChange(change);
      await queryClient.invalidateQueries({ queryKey: RESELLERS_KEY });
    },
  });
  return (
    <Section title={t`1. Certificate request of its server`}>
      <p className="text-muted-foreground text-sm">
        <Trans>
          The server of the reseller creates a request file. Upload it here. In chain mode you then sign it in your root
          app.
        </Trans>
      </p>
      <Dropzone
        id={fileId}
        accept={FILE_TYPES}
        icon={FileUp}
        file={file}
        isPending={upload.isPending}
        title={<Trans>Drop the request file</Trans>}
        hint={<Trans>Or choose it from your computer</Trans>}
        onFile={(chosen) => {
          setFile(chosen);
          upload.mutate(chosen);
        }}
        onClear={() => setFile(null)}
      />
      <FormError error={upload.error} />
    </Section>
  );
}

function CertificateSection({
  reseller,
  change,
  isLocked,
}: {
  reseller: Reseller;
  change: IssuerChange | null;
  isLocked: boolean;
}) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const fileId = useId();
  const [file, setFile] = useState<File | null>(null);
  const kid = change?.issuer.kid ?? reseller.issuer?.kid ?? null;
  const request = change?.request ?? null;
  const install = useMutation({
    mutationFn: async (chosen: File) =>
      withReauth(async () =>
        api("POST", `/v1/resellers/${reseller.id}/issuers/${kid}/certificate`, {
          certificate: (await chosen.text()).trim(),
        }),
      ),
    onSuccess: async () => {
      setFile(null);
      await queryClient.invalidateQueries({ queryKey: RESELLERS_KEY });
    },
  });
  const download = useMutation({
    mutationFn: async () => {
      const certificate = await api<{ certificate: string; kid: string }>(
        "GET",
        `/v1/resellers/${reseller.id}/certificate`,
      );
      downloadFile(`${reseller.slug}-${certificate.kid}.jwt`, certificate.certificate, TOKEN_TYPE);
    },
  });
  const isActive = reseller.issuer?.status === "active";
  const isRenewal = isActive && kid === reseller.issuer?.kid;
  const canInstall = kid !== null && (!isLocked || isRenewal);
  return (
    <Section title={t`2. Signed certificate`}>
      {request && (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground text-sm">
            <Trans>Sign this request in your root app, then upload the certificate file it gives you.</Trans>
          </p>
          <CopyField value={request} label={t`Copy the request`} />
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => downloadFile(`${reseller.slug}-issuer-request.jwt`, request, TOKEN_TYPE)}
            >
              <Download />
              <Trans>Download the request</Trans>
            </Button>
          </div>
        </div>
      )}
      {canInstall && (
        <Dropzone
          id={fileId}
          accept={FILE_TYPES}
          icon={FileUp}
          file={file}
          isPending={install.isPending}
          title={<Trans>Drop the certificate file</Trans>}
          hint={<Trans>The file that your root app exported</Trans>}
          onFile={(chosen) => {
            setFile(chosen);
            install.mutate(chosen);
          }}
          onClear={() => setFile(null)}
        />
      )}
      {kid === null && (
        <Notice tone="warning">
          <Trans>Upload the request of its server first.</Trans>
        </Notice>
      )}
      {kid !== null && !canInstall && (
        <Notice tone="warning">
          <Trans>
            Your Marquekey license does not include resellers. You can only install the renewed certificate of its
            current issuer.
          </Trans>
        </Notice>
      )}
      <FormError error={install.error ?? download.error} />
      {isActive && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            isLoading={download.isPending}
            onClick={() => download.mutate()}
          >
            <Download />
            <Trans>Download the active certificate</Trans>
          </Button>
        </div>
      )}
    </Section>
  );
}

function TokenSection({ reseller }: { reseller: Reseller }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const canRegenerate = useAllows("resellers.regenerateExchangeToken", reseller.productId);
  const [isConfirming, setIsConfirming] = useState(false);
  const regenerate = useMutation({
    mutationFn: () =>
      withReauth(() => api<{ exchangeToken: string }>("POST", `/v1/resellers/${reseller.id}/exchange-token`)),
    onSettled: () => setIsConfirming(false),
  });
  return (
    <Section title={t`3. Exchange token`}>
      <p className="text-muted-foreground text-sm">
        <Trans>
          Its server uses this token to fetch the renewed certificate once a day. A new token stops the previous one.
        </Trans>
      </p>
      {regenerate.data && <SecretShownOnce label={t`Exchange token`} value={regenerate.data.exchangeToken} />}
      <FormError error={regenerate.error} />
      {canRegenerate && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            isLoading={regenerate.isPending}
            onClick={() => setIsConfirming(true)}
          >
            <KeyRound />
            <Trans>Generate a new token</Trans>
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={isConfirming}
        onClose={() => setIsConfirming(false)}
        title={t`Generate a new exchange token?`}
        description={t`The current token stops working right away. Its server cannot fetch renewed certificates until you set the new token there.`}
        confirmLabel={t`Generate token`}
        onConfirm={() => regenerate.mutate()}
        isPending={regenerate.isPending}
      />
    </Section>
  );
}

export function ServerDialog({
  reseller,
  isLocked,
  onClose,
}: {
  reseller: Reseller | null;
  isLocked: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [change, setChange] = useState<IssuerChange | null>(null);
  const close = () => {
    setChange(null);
    onClose();
  };
  return (
    <Dialog
      open={reseller !== null}
      onClose={close}
      title={t`Server of ${reseller?.name ?? ""}`}
      description={t`Its customers activate against its own server. It needs a certificate signed by your root.`}
    >
      {reseller && (
        <div className="flex flex-col gap-4">
          <RequestSection reseller={reseller} onChange={setChange} />
          <CertificateSection reseller={reseller} change={change} isLocked={isLocked} />
          <TokenSection reseller={reseller} />
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={close}>
              <Trans>Close</Trans>
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
