import { Trans, useLingui } from "@lingui/react/macro";
import { sendJson as api, sendFile } from "@marquekey/ui/api-error.ts";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { formatDate, formatDateTime } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Download, FileBadge, Handshake, ImageUp } from "lucide-react";
import { useId, useState } from "react";
import {
  type ClientDetail,
  certificateFileUrl,
  clientQuery,
  clientsPath,
  clientsQuery,
  SLUG_PATTERN,
} from "../infra/queries.ts";

export const route = "/clients/$id";

const SLOTS = [
  { slot: "logo_light", accept: ".svg,.png", isImage: true },
  { slot: "logo_dark", accept: ".svg,.png", isImage: true },
  { slot: "favicon", accept: ".svg,.png,.ico", isImage: true },
  { slot: "font", accept: ".woff2", isImage: false },
] as const;

type Slot = (typeof SLOTS)[number]["slot"];

function useClientUpdate(id: string) {
  const queryClient = useQueryClient();
  return (detail: ClientDetail) => {
    queryClient.setQueryData(clientQuery(id).queryKey, detail);
    return queryClient.invalidateQueries({ queryKey: clientsQuery.queryKey, exact: true });
  };
}

function parsedBrand(text: string, problem: string): Record<string, unknown> {
  let brand: unknown;
  try {
    brand = JSON.parse(text);
  } catch {
    throw new Error(problem);
  }
  if (typeof brand !== "object" || brand === null || Array.isArray(brand)) {
    throw new Error(problem);
  }
  return brand as Record<string, unknown>;
}

function ClientForm({ client }: { client: ClientDetail }) {
  const { t } = useLingui();
  const formId = useId();
  const nameId = useId();
  const slugId = useId();
  const brandId = useId();
  const update = useClientUpdate(client.id);
  const [name, setName] = useState(client.name);
  const [slug, setSlug] = useState(client.slug);
  const [brand, setBrand] = useState(JSON.stringify(client.brand, null, 2));
  const isArchived = client.archivedAt !== null;
  const save = useMutation({
    mutationFn: () =>
      api<ClientDetail>("PUT", `/v1/clients/${client.id}`, {
        slug,
        name: name.trim(),
        brand: parsedBrand(brand, t`The brand must be a JSON object`),
      }),
    onSuccess: update,
  });
  return (
    <FormCard
      id={formId}
      label={t`Client and brand`}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
      actions={
        <Button type="submit" isLoading={save.isPending} disabled={isArchived}>
          <Trans>Save changes</Trans>
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t`Name`} htmlFor={nameId}>
          <Input
            id={nameId}
            required
            disabled={isArchived}
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label={t`Slug`} htmlFor={slugId}>
          <Input
            id={slugId}
            required
            disabled={isArchived}
            autoComplete="off"
            spellCheck={false}
            pattern={SLUG_PATTERN}
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
          />
        </Field>
      </div>
      <Field
        label={t`Brand`}
        htmlFor={brandId}
        hint={t`A JSON object with the brand this reseller uses in your product. Changing it adds a version to the history.`}
      >
        <Textarea
          id={brandId}
          isCode
          rows={8}
          disabled={isArchived}
          spellCheck={false}
          value={brand}
          onChange={(event) => setBrand(event.target.value)}
        />
      </Field>
      <FormError error={save.error} />
      {save.isSuccess && (
        <Notice>
          <Trans>Client saved.</Trans>
        </Notice>
      )}
    </FormCard>
  );
}

function SlotCard({
  client,
  slot,
  accept,
  isImage,
}: {
  client: ClientDetail;
  slot: Slot;
  accept: string;
  isImage: boolean;
}) {
  const { t } = useLingui();
  const inputId = useId();
  const update = useClientUpdate(client.id);
  const labels: Record<Slot, string> = {
    logo_light: t`Logo for light backgrounds`,
    logo_dark: t`Logo for dark backgrounds`,
    favicon: t`Favicon`,
    font: t`Font`,
  };
  const asset = client.assets[slot];
  const put = useMutation({
    mutationFn: (file: File) => sendFile<ClientDetail>("PUT", `/v1/clients/${client.id}/assets/${slot}`, file),
    onSuccess: update,
  });
  const remove = useMutation({
    mutationFn: () => api<ClientDetail>("DELETE", `/v1/clients/${client.id}/assets/${slot}`),
    onSuccess: update,
  });
  return (
    <div className="flex flex-col gap-2">
      <p className="font-medium text-sm">{labels[slot]}</p>
      {asset && isImage && (
        <div className="flex h-20 items-center justify-center rounded-lg border bg-muted/40 p-2">
          <img
            src={`/v1/clients/${client.id}/assets/${slot}?v=${asset.sha256}`}
            alt=""
            className="max-h-full max-w-full"
          />
        </div>
      )}
      <Dropzone
        id={inputId}
        accept={accept}
        icon={ImageUp}
        title={<Trans>Choose a file</Trans>}
        ariaLabel={labels[slot]}
        isPending={put.isPending || remove.isPending}
        isDisabled={client.archivedAt !== null}
        {...(asset ? { file: { name: asset.contentType } } : {})}
        onFile={(file) => put.mutate(file)}
        onClear={() => remove.mutate()}
      />
      <FormError error={put.error ?? remove.error} />
    </div>
  );
}

function BrandHistory({ client }: { client: ClientDetail }) {
  const { t } = useLingui();
  const update = useClientUpdate(client.id);
  const restore = useMutation({
    mutationFn: (version: number) =>
      api<ClientDetail>("POST", `/v1/clients/${client.id}/brand-versions/${version}/restore`),
    onSuccess: update,
  });
  return (
    <ListCard title={t`Brand history`} description={t`Restore adds a new version with the content of an old one.`}>
      <FormError error={restore.error} />
      <Table label={t`Brand history`}>
        <TableHead>
          <tr>
            <Th>{t`Version`}</Th>
            <Th>{t`Assets`}</Th>
            <Th>{t`Created`}</Th>
            <Th align="end">{t`Actions`}</Th>
          </tr>
        </TableHead>
        <tbody>
          {client.versions.map((version) => (
            <TableRow key={version.version}>
              <Td className="tabular-nums">{version.version}</Td>
              <Td>
                <code translate="no" className="font-mono text-xs">
                  {Object.keys(version.assets).join(", ")}
                </code>
              </Td>
              <Td className="whitespace-nowrap">{formatDateTime(version.createdAt)}</Td>
              <Td align="end">
                {version.version === client.brandVersion ? (
                  <span className="text-muted-foreground text-sm">
                    <Trans>Current</Trans>
                  </span>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={client.archivedAt !== null}
                    isLoading={restore.isPending && restore.variables === version.version}
                    onClick={() => restore.mutate(version.version)}
                  >
                    <Trans>Restore</Trans>
                  </Button>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
    </ListCard>
  );
}

function Certificates({ client }: { client: ClientDetail }) {
  const { t } = useLingui();
  return (
    <ListCard title={t`Certificates`} description={t`Issuer certificates signed for this client.`}>
      <Table label={t`Certificates`}>
        <TableHead>
          <tr>
            <Th>{t`Issuer`}</Th>
            <Th>{t`Signed`}</Th>
            <Th>{t`Expires`}</Th>
            <Th align="end">{t`File`}</Th>
          </tr>
        </TableHead>
        <tbody>
          {client.certificates.map((certificate) => (
            <TableRow key={certificate.id}>
              <Td>
                <code translate="no" className="break-all font-mono text-xs">
                  {certificate.issuerKid}
                </code>
              </Td>
              <Td className="whitespace-nowrap">{formatDate(certificate.createdAt)}</Td>
              <Td className="whitespace-nowrap">{formatDate(certificate.exp)}</Td>
              <Td align="end">
                <a
                  href={certificateFileUrl(certificate.id)}
                  download
                  aria-label={t`Download the certificate of ${certificate.issuerKid}`}
                  className={buttonVariants({ variant: "ghost", size: "icon-md" })}
                >
                  <Download aria-hidden="true" />
                </a>
              </Td>
            </TableRow>
          ))}
          <TableState
            columns={4}
            isLoading={false}
            error={null}
            isEmpty={client.certificates.length === 0}
            emptyIcon={FileBadge}
            emptyTitle={t`No certificates yet`}
            emptyDescription={t`Choose this client when you sign the request of the reseller.`}
          />
        </tbody>
      </Table>
    </ListCard>
  );
}

function Lifecycle({ client }: { client: ClientDetail }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const deleteHintId = useId();
  const update = useClientUpdate(client.id);
  const isArchived = client.archivedAt !== null;
  const hasCertificates = client.certificates.length > 0;
  const archive = useMutation({
    mutationFn: () => api<ClientDetail>("POST", `/v1/clients/${client.id}/${isArchived ? "unarchive" : "archive"}`),
    onSuccess: update,
  });
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/clients/${client.id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: clientsQuery.queryKey, exact: true });
      await navigate({ to: clientsPath });
    },
  });
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex gap-2">
        <Button variant="outline" isLoading={archive.isPending} onClick={() => archive.mutate()}>
          {isArchived ? <Trans>Unarchive</Trans> : <Trans>Archive</Trans>}
        </Button>
        <ConfirmButton
          variant="ghost"
          disabled={hasCertificates}
          {...(hasCertificates ? { "aria-describedby": deleteHintId } : {})}
          title={t`Delete ${client.name}?`}
          description={t`Its brand history goes with it. A client with certificates can only be archived.`}
          confirmLabel={t`Delete client`}
          onConfirm={() => remove.mutate()}
        >
          <Trans>Delete</Trans>
        </ConfirmButton>
      </div>
      {hasCertificates && (
        <p id={deleteHintId} className="text-muted-foreground text-xs">
          <Trans>A client with certificates can't be deleted. Archive it instead.</Trans>
        </p>
      )}
      <FormError error={archive.error ?? remove.error} />
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const { id = "" } = useParams({ strict: false }) as { id?: string };
  const client = useQuery(clientQuery(id));
  if (!client.data) {
    return <LoadingOrError error={client.error} />;
  }
  const detail = client.data;
  return (
    <div className="flex flex-col gap-6">
      <title>{detail.name}</title>
      <PageHeader
        icon={Handshake}
        title={detail.name}
        description={t`Brand version ${detail.brandVersion}`}
        actions={<Lifecycle client={detail} />}
      />
      {detail.archivedAt !== null && (
        <Notice tone="warning">
          <Trans>This client is archived. Unarchive it to change its brand or sign certificates for it.</Trans>
        </Notice>
      )}
      <ClientForm key={JSON.stringify([detail.name, detail.slug, detail.brand])} client={detail} />
      <ListCard title={t`Assets`} description={t`Checked with the same rules as the brand of a distribution.`}>
        <div className="grid gap-4 sm:grid-cols-2">
          {SLOTS.map(({ slot, accept, isImage }) => (
            <SlotCard key={slot} client={detail} slot={slot} accept={accept} isImage={isImage} />
          ))}
        </div>
      </ListCard>
      <BrandHistory client={detail} />
      <Certificates client={detail} />
    </div>
  );
}
