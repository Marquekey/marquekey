import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { formatDate, formatDateOrNever } from "@marquekey/ui/format.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ImageUp } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../../infra/api.ts";
import { useReauth } from "../../infra/reauth.tsx";
import {
  type AssetSlot,
  type BrandSchema,
  DISTRIBUTION_KEY,
  type DistributionBrand,
  downloadBundle,
  fileAsBase64,
  installDistributionIssuer,
  versionsQuery,
} from "./distribution.queries.ts";

const ACCEPTED_TYPES: Record<string, string> = {
  svg: ".svg,image/svg+xml",
  png: ".png,image/png",
  ico: ".ico,image/x-icon",
  woff2: ".woff2,font/woff2",
};

const DEFAULT_SCHEMA = JSON.stringify(
  { type: "object", required: ["productName"], properties: { productName: { type: "string", minLength: 1 } } },
  null,
  2,
);
const DEFAULT_SLOTS = JSON.stringify({ logo_light: { required: true, types: ["svg", "png"] } }, null, 2);

function jsonText(value: unknown) {
  return JSON.stringify(value, null, 2);
}

function parseObject(text: string, invalid: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(invalid);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(invalid);
  }
  return parsed as Record<string, unknown>;
}

function useRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: DISTRIBUTION_KEY });
}

function useSlotLabels(): Record<AssetSlot, string> {
  const { t } = useLingui();
  return {
    logo_light: t`Logo for light themes`,
    logo_dark: t`Logo for dark themes`,
    favicon: t`Favicon`,
    font: t`Font`,
  };
}

export function SchemaDialog({
  productId,
  latest,
  onClose,
}: {
  productId: string;
  latest: BrandSchema | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const schemaId = useId();
  const slotsId = useId();
  const refresh = useRefresh();
  const [schema, setSchema] = useState(() => (latest ? jsonText(latest.schema) : DEFAULT_SCHEMA));
  const [slots, setSlots] = useState(() => (latest ? jsonText(latest.assetSlots) : DEFAULT_SLOTS));
  const save = useMutation({
    mutationFn: () =>
      api<BrandSchema>("POST", "/v1/distribution/schemas", {
        productId,
        schema: parseObject(schema, t`The brand schema is not valid JSON`),
        assetSlots: parseObject(slots, t`The asset slots are not valid JSON`),
      }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={latest ? t`New schema version` : t`Define the brand schema`}
      description={t`Versions never change: saving creates version ${(latest?.version ?? 0) + 1}. Brands keep the version they were saved with.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t`JSON Schema of the brand`}
          htmlFor={schemaId}
          error={fieldMessageOf(save.error, "schema")}
          hint={t`What your product accepts: names, colors, texts and URLs.`}
        >
          <Textarea id={schemaId} isCode rows={12} value={schema} onChange={(event) => setSchema(event.target.value)} />
        </Field>
        <Field
          label={t`Asset slots`}
          htmlFor={slotsId}
          hint={t`logo_light, logo_dark, favicon or font, each with required, types, maxBytes, maxWidth and maxHeight.`}
        >
          <Textarea id={slotsId} isCode rows={6} value={slots} onChange={(event) => setSlots(event.target.value)} />
        </Field>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            <Trans>Save schema</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function BrandDialog({
  productId,
  schema,
  brand,
  onClose,
}: {
  productId: string;
  schema: BrandSchema;
  brand: DistributionBrand | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const nameId = useId();
  const contentId = useId();
  const slotId = useId();
  const refresh = useRefresh();
  const slotLabels = useSlotLabels();
  const [name, setName] = useState(brand?.name ?? "");
  const [content, setContent] = useState(() => jsonText(brand?.current.brand ?? {}));
  const [files, setFiles] = useState<Partial<Record<AssetSlot, File>>>({});
  const save = useMutation({
    mutationFn: async () => {
      const entries = await Promise.all(
        Object.entries(files).map(async ([slot, file]) => [slot, { data: await fileAsBase64(file) }] as const),
      );
      const body = {
        name: name.trim(),
        brand: parseObject(content, t`The brand is not valid JSON`),
        assets: Object.fromEntries(entries),
      };
      return brand
        ? api<DistributionBrand>("PATCH", `/v1/distribution/brands/${brand.id}`, body)
        : api<DistributionBrand>("POST", "/v1/distribution/brands", { productId, ...body });
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const slots = Object.entries(schema.assetSlots) as [AssetSlot, { required: boolean; types: string[] }][];
  return (
    <Dialog
      open
      onClose={onClose}
      title={brand ? t`Edit ${brand.name}` : t`New distribution brand`}
      description={t`Checked against schema version ${schema.version}. Each change creates a new version to sign.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t`Name`} htmlFor={nameId} error={fieldMessageOf(save.error, "name")}>
          <Input id={nameId} required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={t`Brand content (JSON)`} htmlFor={contentId} error={fieldMessageOf(save.error, "brand")}>
          <Textarea
            id={contentId}
            isCode
            rows={10}
            value={content}
            onChange={(event) => setContent(event.target.value)}
          />
        </Field>
        {slots.map(([slot, definition]) => {
          const hasStored = brand?.current.assets[slot] !== undefined;
          const file = files[slot];
          return (
            <Field key={slot} label={slotLabels[slot]} htmlFor={`${slotId}-${slot}`}>
              <Dropzone
                id={`${slotId}-${slot}`}
                accept={definition.types.map((type) => ACCEPTED_TYPES[type]).join(",")}
                title={hasStored ? t`Replace the current file` : t`Choose a file`}
                hint={definition.types.join(", ")}
                icon={ImageUp}
                file={file ? { name: file.name, size: file.size } : null}
                isRequired={definition.required && !hasStored}
                onFile={(next) => setFiles((current) => ({ ...current, [slot]: next }))}
                onClear={() =>
                  setFiles((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== slot)))
                }
              />
            </Field>
          );
        })}
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            <Trans>Save brand</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function HistoryDialog({
  brand,
  canRestore,
  onClose,
}: {
  brand: DistributionBrand;
  canRestore: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const refresh = useRefresh();
  const versions = useQuery(versionsQuery(brand.id));
  const restore = useMutation({
    mutationFn: (version: number) => api("POST", `/v1/distribution/brands/${brand.id}/restore/${version}`),
    onSuccess: refresh,
  });
  const download = useMutation({ mutationFn: (version: number) => downloadBundle(brand.id, version) });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t`History of ${brand.name}`}
      description={t`Restoring a version creates a new one with its content, ready to sign.`}
    >
      <ol className="flex flex-col divide-y divide-border">
        {versions.data?.data.map((version) => (
          <li key={version.version} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0 text-sm">
              <p className="font-medium">
                <Trans>Version {version.version}</Trans>
              </p>
              <p className="text-muted-foreground text-xs">
                {version.isSigned ? (
                  <Trans>Signed until {formatDateOrNever(version.exp)}</Trans>
                ) : (
                  <Trans>Not signed, saved {formatDate(version.createdAt)}</Trans>
                )}
              </p>
            </div>
            <div className="flex gap-2">
              {version.isSigned && (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={t`Download version ${version.version}`}
                  onClick={() => download.mutate(version.version)}
                >
                  <Trans>Download</Trans>
                </Button>
              )}
              {canRestore && version.version !== brand.currentVersion && (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={t`Restore version ${version.version}`}
                  isLoading={restore.isPending && restore.variables === version.version}
                  onClick={() => restore.mutate(version.version)}
                >
                  <Trans>Restore</Trans>
                </Button>
              )}
            </div>
          </li>
        ))}
      </ol>
      <FormError error={versions.error ?? restore.error ?? download.error} />
    </Dialog>
  );
}

export function RootSignatureDialog({
  brand,
  request,
  onClose,
}: {
  brand: DistributionBrand;
  request: unknown;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const tokenId = useId();
  const refresh = useRefresh();
  const [token, setToken] = useState("");
  const install = useMutation({
    mutationFn: () => api("POST", `/v1/distribution/brands/${brand.id}/sign`, { document: token.trim() }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t`Sign ${brand.name} in the root app`}
      description={t`The key of this issuer never reaches the server. Copy this request into the root app and paste the signature back.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          install.mutate();
        }}
      >
        <CopyField value={JSON.stringify(request)} label={t`Copy the request`} />
        <Field
          label={t`Signature from the root app`}
          htmlFor={tokenId}
          error={fieldMessageOf(install.error, "document")}
        >
          <Textarea
            id={tokenId}
            isCode
            required
            rows={4}
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </Field>
        <FormError error={install.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={install.isPending}>
            <Trans>Install the signature</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function IssuerCertificateDialog({ productId, onClose }: { productId: string; onClose: () => void }) {
  const { t } = useLingui();
  const certificateId = useId();
  const [certificate, setCertificate] = useState("");
  const refresh = useRefresh();
  const withReauth = useReauth();
  const install = useMutation({
    mutationFn: () => installDistributionIssuer(withReauth, productId, certificate),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t`Install the issuer certificate`}
      description={t`This product signs in the root app. Create the distribution issuer there and paste its certificate.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          install.mutate();
        }}
      >
        <Field label={t`Certificate`} htmlFor={certificateId} error={fieldMessageOf(install.error, "certificate")}>
          <Textarea
            id={certificateId}
            isCode
            required
            rows={6}
            value={certificate}
            onChange={(event) => setCertificate(event.target.value)}
          />
        </Field>
        <FormError error={install.error} />
        <Notice tone="warning">
          <Trans>The certificate must carry only brand.sign. It can never sign licenses.</Trans>
        </Notice>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={install.isPending}>
            <Trans>Install certificate</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
