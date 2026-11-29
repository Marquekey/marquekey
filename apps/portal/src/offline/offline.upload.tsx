import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { Field, FormError, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, Download, FileUp } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { api } from "../infra/api.ts";
import { downloadText } from "../infra/download.ts";
import type { OfflineAnswer, PortalLicense } from "../infra/types.ts";
import { CameraScanner } from "./offline.camera.tsx";
import type { RequestKind } from "./offline.decode.ts";
import { imagePixels, PHOTO_MAX_BYTES } from "./offline.image.ts";

type Source = "file" | "text" | "camera";

const decoder = () => import("./offline.decode.ts");

const ACCEPTED = ".txt,.jwt,.req,.request,text/plain,image/*";

const KIND_LABELS = {
  activation: msg`Activation request`,
  refresh: msg`Renewal request`,
  deactivation: msg`Deactivation request`,
} as const;

const SUBMIT_LABELS = {
  activation: msg`Get activation file`,
  refresh: msg`Get renewal file`,
  deactivation: msg`Deactivate instance`,
} as const;

function fileNameOf(answer: OfflineAnswer): string {
  return `${answer.activationId ?? answer.kind}.mkb`;
}

function readRequest(text: string) {
  return {
    queryKey: ["offline-request", text],
    queryFn: () => decoder().then((module) => module.requestFromText(text)),
    enabled: text.trim() !== "",
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  };
}

function Detected({ kind, isInvalid }: { kind: RequestKind | null; isInvalid: boolean }) {
  const { i18n } = useLingui();
  if (isInvalid) {
    return (
      <p role="alert" className="flex items-center gap-2 text-destructive text-sm">
        <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
        <Trans>This is not an offline request from the product. Check that nothing is missing.</Trans>
      </p>
    );
  }
  if (kind === null) {
    return null;
  }
  return (
    <p role="status" className="flex items-center gap-2 font-medium text-sm">
      <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-success" />
      {i18n._(KIND_LABELS[kind])}
    </p>
  );
}

function Answer({ answer, productName, onAgain }: { answer: OfflineAnswer; productName: string; onAgain: () => void }) {
  const { bundle } = answer;
  return (
    <div className="flex flex-col gap-4">
      {bundle !== null ? (
        <Notice>
          <Trans>
            The file was downloaded. Copy it to the machine and install it on the license screen of {productName}.
          </Trans>
        </Notice>
      ) : (
        <Notice tone={answer.activationId === null ? "info" : "success"}>
          {answer.activationId === null ? (
            <Trans>There was nothing to deactivate: the instance was no longer active on this license.</Trans>
          ) : (
            <Trans>The instance was deactivated and its place is free for another one.</Trans>
          )}
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        {bundle !== null && (
          <Button variant="outline" onClick={() => downloadText(fileNameOf(answer), bundle)}>
            <Download aria-hidden="true" />
            <Trans>Download again</Trans>
          </Button>
        )}
        <Button variant="ghost" onClick={onAgain}>
          <Trans>Upload another request</Trans>
        </Button>
      </div>
    </div>
  );
}

function SourceInput({
  source,
  text,
  onText,
}: {
  source: Source;
  text: string;
  onText: (text: string, fileName?: string) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  async function receive(file: File) {
    setFileError(null);
    setFileName(file.name);
    const isImage = file.type.startsWith("image/");
    const { REQUEST_FILE_MAX_BYTES, qrTextOf } = await decoder();
    if (file.size > (isImage ? PHOTO_MAX_BYTES : REQUEST_FILE_MAX_BYTES)) {
      setFileError(
        isImage
          ? t`This photo is too large. Take a smaller photo of the QR code, or paste the request as text.`
          : t`This file is too large to be an offline request. Choose the request file the product saved.`,
      );
      onText("");
      return;
    }
    if (!isImage) {
      onText((await file.text()).trim());
      return;
    }
    const pixels = await imagePixels(file).catch(() => null);
    const found = pixels ? qrTextOf(pixels) : null;
    if (found === null) {
      setFileError(t`No QR code was found in this image. Try a sharper photo, or paste the request as text.`);
      onText("");
      return;
    }
    onText(found);
  }
  if (source === "camera") {
    return <CameraScanner onText={onText} />;
  }
  if (source === "file") {
    return (
      <div className="flex flex-col gap-2">
        <Dropzone
          id={`${id}-file`}
          accept={ACCEPTED}
          icon={FileUp}
          file={fileName === null ? null : { name: fileName }}
          title={<Trans>Drop the request file or a photo of the QR code, or choose it</Trans>}
          hint={<Trans>The product saves the request as a file or shows it as a QR code.</Trans>}
          onFile={(file) => void receive(file)}
          onClear={() => {
            setFileName(null);
            setFileError(null);
            onText("");
          }}
        />
        {fileError && (
          <p role="alert" className="text-destructive text-sm">
            {fileError}
          </p>
        )}
      </div>
    );
  }
  return (
    <Field
      label={t`Request`}
      htmlFor={`${id}-text`}
      hint={t`Paste the request text, including the MKQ1: start if it has one.`}
    >
      <Textarea
        isCode
        id={`${id}-text`}
        rows={5}
        autoComplete="off"
        value={text}
        onChange={(event) => onText(event.target.value)}
      />
    </Field>
  );
}

export function OfflineUpload({
  licenses,
  initialLicenseId,
}: {
  licenses: readonly PortalLicense[];
  initialLicenseId: string | null;
}) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const licenseFieldId = useId();
  const sourceTabsId = useId();
  const [licenseId, setLicenseId] = useState(
    () => licenses.find((license) => license.id === initialLicenseId)?.id ?? licenses[0]?.id ?? "",
  );
  const [source, setSource] = useState<Source>("file");
  const [text, setText] = useState("");
  useEffect(() => {
    const hash = window.location.hash;
    if (hash.length > 1) {
      void decoder().then(({ preloadedRequest }) => {
        const preloaded = preloadedRequest(hash);
        if (preloaded !== null) {
          setSource("text");
          setText(preloaded);
        }
      });
    }
  }, []);
  const read = useQuery(readRequest(text));
  const request = read.data ?? null;
  const license = licenses.find((candidate) => candidate.id === licenseId);
  const upload = useMutation({
    mutationFn: (token: string) =>
      api<OfflineAnswer>("POST", `/v1/portal/licenses/${encodeURIComponent(licenseId)}/offline`, { request: token }),
    onSuccess: (answer) => {
      if (answer.bundle !== null) {
        downloadText(fileNameOf(answer), answer.bundle);
      }
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ["activations", licenseId] }),
        queryClient.invalidateQueries({ queryKey: ["license", licenseId] }),
        queryClient.invalidateQueries({ queryKey: ["licenses"] }),
      ]);
    },
  });
  const restart = () => {
    upload.reset();
    setText("");
    setSource("file");
  };
  if (upload.data && license) {
    return <Answer answer={upload.data} productName={license.product.name} onAgain={restart} />;
  }
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (request) {
          upload.mutate(request.token);
        }
      }}
    >
      {licenses.length > 1 && (
        <Field label={t`License`} htmlFor={licenseFieldId}>
          <Select id={licenseFieldId} value={licenseId} onChange={(event) => setLicenseId(event.target.value)}>
            {licenses.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {`${candidate.planName} · ${candidate.customer.name}`}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {license && !license.canActivateOffline && (
        <Notice tone="info">
          <Trans>This license is not active right now: here you can only deactivate an instance.</Trans>
        </Notice>
      )}
      <div className="flex flex-col gap-4">
        <Tabs
          label={t`How to give the request`}
          idBase={sourceTabsId}
          value={source}
          onChange={(next) => {
            setSource(next);
            setText("");
            upload.reset();
          }}
          tabs={[
            { value: "file", label: t`File or photo` },
            { value: "text", label: t`Paste text` },
            { value: "camera", label: t`Scan with camera` },
          ]}
        />
        <TabPanel idBase={sourceTabsId} value={source} className="flex flex-col gap-4">
          <SourceInput key={source} source={source} text={text} onText={setText} />
          <Detected kind={request?.kind ?? null} isInvalid={read.isSuccess && request === null} />
        </TabPanel>
      </div>
      <FormError error={upload.error} />
      <div>
        {request?.kind === "deactivation" ? (
          <ConfirmButton
            variant="destructive"
            isLoading={upload.isPending}
            title={t`Deactivate this instance?`}
            description={
              <Trans>
                The instance gave up its license when it created this request. Its place goes back to the license, at
                the latest when its last document expires.
              </Trans>
            }
            confirmLabel={t`Deactivate`}
            onConfirm={() => upload.mutate(request.token)}
          >
            {i18n._(SUBMIT_LABELS.deactivation)}
          </ConfirmButton>
        ) : (
          <Button type="submit" disabled={request === null} isLoading={upload.isPending}>
            {request ? i18n._(SUBMIT_LABELS[request.kind]) : t`Get activation file`}
          </Button>
        )}
      </div>
    </form>
  );
}
