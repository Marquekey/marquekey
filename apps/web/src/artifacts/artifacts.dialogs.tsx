import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { api } from "../infra/api.ts";
import { useAllows, useCan } from "../infra/can.ts";
import { productsQuery } from "../infra/product.queries.ts";
import { useProductScope, useVendorId } from "../infra/product-scope.ts";
import {
  ARTIFACTS_KEY,
  type Artifact,
  type ArtifactAccess,
  type ArtifactStorage,
  artifactStorageQuery,
  DEFAULT_ACCESS,
  type LicenseState,
} from "./artifacts.queries.ts";
import { exceedsLimit, uploadArtifactFile } from "./artifacts.upload.ts";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const STATES: LicenseState[] = ["valid", "grace", "expired"];

function csv(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function AccessFields({ access, onChange }: { access: ArtifactAccess; onChange: (next: ArtifactAccess) => void }) {
  const { t } = useLingui();
  const featuresId = useId();
  const labels: Record<LicenseState, string> = { valid: t`Valid`, grace: t`In grace period`, expired: t`Expired` };
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border p-3">
      <legend className="px-1 font-medium text-sm">
        <Trans>Who can download</Trans>
      </legend>
      <Checkbox
        label={t`Anyone, without a license`}
        checked={access.public}
        onChange={(event) => onChange({ ...access, public: event.target.checked })}
      />
      {!access.public && (
        <>
          <div className="flex flex-wrap gap-x-4">
            {STATES.map((state) => (
              <Checkbox
                key={state}
                label={labels[state]}
                checked={access.states.includes(state)}
                onChange={(event) =>
                  onChange({
                    ...access,
                    states: event.target.checked
                      ? [...access.states, state]
                      : access.states.filter((item) => item !== state),
                  })
                }
              />
            ))}
          </div>
          {access.states.includes("expired") && (
            <Checkbox
              label={t`Expired licenses only get releases published before their contract ended`}
              checked={access.publishedBefore === "contract_end"}
              onChange={(event) => {
                const { publishedBefore: _removed, ...rest } = access;
                onChange(event.target.checked ? { ...rest, publishedBefore: "contract_end" } : rest);
              }}
            />
          )}
          <Checkbox
            label={t`Include trial licenses`}
            checked={access.includeTrials}
            onChange={(event) => onChange({ ...access, includeTrials: event.target.checked })}
          />
          <Field
            label={t`Features (any of them)`}
            htmlFor={featuresId}
            hint={t`Comma separated feature codes. Empty means every license.`}
          >
            <Input
              id={featuresId}
              autoComplete="off"
              value={access.features.join(", ")}
              onChange={(event) => onChange({ ...access, features: csv(event.target.value) })}
            />
          </Field>
        </>
      )}
    </fieldset>
  );
}

export function ReleaseDialog({
  release,
  open,
  onClose,
}: {
  release: Artifact | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const vendorId = useVendorId();
  const scoped = useProductScope();
  const products = useQuery(productsQuery(vendorId));
  const [seed, setSeed] = useState<string | null>(null);
  const [productId, setProductId] = useState("");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [channel, setChannel] = useState("stable");
  const [version, setVersion] = useState("");
  const [notes, setNotes] = useState("");
  const [access, setAccess] = useState<ArtifactAccess>(DEFAULT_ACCESS);
  const ids = { product: useId(), name: useId(), slug: useId(), channel: useId(), version: useId(), notes: useId() };
  const key = release?.id ?? "new";
  if (open && seed !== key) {
    setSeed(key);
    setProductId(release?.productId ?? scoped ?? "");
    setName(release?.name ?? "");
    setSlug(release?.slug ?? "");
    setChannel(release?.channel ?? "stable");
    setVersion(release?.version ?? "");
    setNotes(release?.notesMd ?? "");
    setAccess(release?.access ?? DEFAULT_ACCESS);
  }
  const save = useMutation({
    gcTime: 0,
    mutationFn: () =>
      release
        ? api("PATCH", `/v1/artifacts/${release.id}`, { name: name.trim(), notesMd: notes, access })
        : api("POST", "/v1/artifacts", {
            productId,
            name: name.trim(),
            slug,
            channel: channel.trim(),
            version: version.trim(),
            notesMd: notes,
            access,
          }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ARTIFACTS_KEY });
      close();
    },
  });
  const close = () => {
    setSeed(null);
    save.reset();
    onClose();
  };
  const isValid =
    name.trim() !== "" &&
    (release !== null || (productId !== "" && SLUG.test(slug) && version.trim() !== "" && channel.trim() !== "")) &&
    (access.public || access.states.length > 0);
  return (
    <Dialog
      open={open}
      onClose={close}
      title={release ? t`Edit release` : t`New release`}
      description={t`A release is one version of one thing you ship. Add its files next, then publish it.`}
    >
      <form
        className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        {!release && (
          <Field label={t`Product`} htmlFor={ids.product} error={fieldMessageOf(save.error, "productId")}>
            <Select id={ids.product} value={productId} required onChange={(event) => setProductId(event.target.value)}>
              <option value="">{t`Pick a product`}</option>
              {products.data?.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(save.error, "name")}>
          <Input
            id={ids.name}
            required
            maxLength={120}
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        {!release && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label={t`Identifier`}
              htmlFor={ids.slug}
              error={fieldMessageOf(save.error, "slug")}
              hint={t`Lowercase letters, digits and dashes.`}
            >
              <Input
                id={ids.slug}
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="server"
                value={slug}
                onChange={(event) => setSlug(event.target.value)}
              />
            </Field>
            <Field label={t`Channel`} htmlFor={ids.channel} error={fieldMessageOf(save.error, "channel")}>
              <Input
                id={ids.channel}
                required
                autoComplete="off"
                spellCheck={false}
                value={channel}
                onChange={(event) => setChannel(event.target.value)}
              />
            </Field>
            <Field label={t`Version`} htmlFor={ids.version} error={fieldMessageOf(save.error, "version")}>
              <Input
                id={ids.version}
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="2.4.1"
                value={version}
                onChange={(event) => setVersion(event.target.value)}
              />
            </Field>
          </div>
        )}
        <Field
          label={t`Release notes`}
          htmlFor={ids.notes}
          error={fieldMessageOf(save.error, "notesMd")}
          hint={t`Markdown. It is shown as plain text.`}
        >
          <Textarea
            id={ids.notes}
            rows={4}
            maxLength={20000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>
        <AccessFields access={access} onChange={setAccess} />
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending} disabled={!isValid}>
            {release ? <Trans>Save release</Trans> : <Trans>Create release</Trans>}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function AddFileDialog({ release, onClose }: { release: Artifact | null; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const platformId = useId();
  const fileId = useId();
  const [platform, setPlatform] = useState("linux-amd64");
  const [file, setFile] = useState<File | null>(null);
  const canReadStorage = useAllows("artifactStorage.get");
  const storage = useQuery({ ...artifactStorageQuery(), enabled: canReadStorage });
  const maxBytes = storage.data?.maxFileBytes ?? null;
  const isTooLarge = file !== null && exceedsLimit(file, maxBytes);
  const controller = useRef<AbortController | null>(null);
  const upload = useMutation({
    gcTime: 0,
    mutationFn: () => {
      if (!release || !file) {
        throw new Error("pick a file");
      }
      controller.current = new AbortController();
      return uploadArtifactFile(release.id, platform.trim(), file, { maxBytes, signal: controller.current.signal });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ARTIFACTS_KEY });
      close();
    },
  });
  const close = () => {
    controller.current?.abort();
    controller.current = null;
    setFile(null);
    upload.reset();
    onClose();
  };
  return (
    <Dialog
      open={release !== null}
      onClose={close}
      title={t`Add a file`}
      description={t`One file per platform. The browser computes its checksum and uploads it to your file storage.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          upload.mutate();
        }}
      >
        <Field
          label={t`Platform`}
          htmlFor={platformId}
          error={fieldMessageOf(upload.error, "platform")}
          hint={t`For example linux-amd64, darwin-arm64 or any.`}
        >
          <Input
            id={platformId}
            required
            autoComplete="off"
            spellCheck={false}
            value={platform}
            onChange={(event) => setPlatform(event.target.value)}
          />
        </Field>
        <Field
          label={t`File`}
          htmlFor={fileId}
          error={fieldMessageOf(upload.error, "filename")}
          hint={t`For very large files, use the API or your CI.`}
        >
          <Input id={fileId} type="file" required onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </Field>
        {isTooLarge && (
          <Notice tone="warning">
            <Trans>This file is larger than the instance allows, so it is not uploaded.</Trans>
          </Notice>
        )}
        <FormError error={upload.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            isLoading={upload.isPending}
            disabled={!file || isTooLarge || (storage.isPending && canReadStorage) || platform.trim() === ""}
          >
            <Trans>Upload file</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function YankDialog({ release, onClose }: { release: Artifact | null; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const yank = useMutation({
    gcTime: 0,
    mutationFn: () => api("POST", `/v1/artifacts/${release?.id}/yank`, reason.trim() ? { reason: reason.trim() } : {}),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ARTIFACTS_KEY });
      close();
    },
  });
  const close = () => {
    setReason("");
    yank.reset();
    onClose();
  };
  return (
    <Dialog
      open={release !== null}
      onClose={close}
      title={t`Withdraw this release?`}
      description={t`It stops being offered for download. Products that already installed it keep working. This cannot be undone.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          yank.mutate();
        }}
      >
        <Field label={t`Reason (optional)`} htmlFor={reasonId} error={fieldMessageOf(yank.error, "reason")}>
          <Input
            id={reasonId}
            maxLength={500}
            autoComplete="off"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <FormError error={yank.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="destructive" isLoading={yank.isPending}>
            <Trans>Withdraw release</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function StorageDialog({ storage, open, onClose }: { storage: ArtifactStorage; open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const ids = {
    kind: useId(),
    endpoint: useId(),
    region: useId(),
    bucket: useId(),
    folder: useId(),
    key: useId(),
    secret: useId(),
  };
  const [seed, setSeed] = useState(false);
  const [kind, setKind] = useState<"local" | "s3">("local");
  const [endpoint, setEndpoint] = useState("");
  const [region, setRegion] = useState("us-east-1");
  const [bucket, setBucket] = useState("");
  const [folder, setFolder] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  if (open && !seed) {
    setSeed(true);
    setKind(storage.kind);
    setEndpoint(storage.config?.endpoint ?? "");
    setRegion(storage.config?.region ?? "us-east-1");
    setBucket(storage.config?.bucket ?? "");
    setFolder(storage.config?.folder ?? "");
    setAccessKeyId("");
    setSecretAccessKey("");
  }
  const hasNewCredentials = accessKeyId !== "" || secretAccessKey !== "";
  const save = useMutation({
    gcTime: 0,
    mutationFn: () =>
      api("PUT", "/v1/artifact-storage", {
        kind,
        ...(kind === "s3"
          ? {
              config: {
                ...(endpoint.trim() ? { endpoint: endpoint.trim() } : {}),
                region: region.trim(),
                bucket: bucket.trim(),
                ...(folder.trim() ? { folder: folder.trim() } : {}),
              },
              ...(hasNewCredentials ? { credentials: { accessKeyId, secretAccessKey } } : {}),
            }
          : {}),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ARTIFACTS_KEY });
      close();
    },
  });
  const close = () => {
    setSeed(false);
    save.reset();
    onClose();
  };
  const needsCredentials = kind === "s3" && !storage.hasCredentials;
  const isValid =
    kind === "local" ||
    (bucket.trim() !== "" &&
      (!needsCredentials || (accessKeyId !== "" && secretAccessKey !== "")) &&
      (!hasNewCredentials || (accessKeyId !== "" && secretAccessKey !== "")));
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t`File storage`}
      description={t`Where the files of your releases live. Customers download from the bucket with short-lived links, so the traffic does not go through this server.`}
    >
      <form
        className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t`Kind`} htmlFor={ids.kind} error={fieldMessageOf(save.error, "kind")}>
          <Select id={ids.kind} value={kind} onChange={(event) => setKind(event.target.value as "local" | "s3")}>
            <option value="local">{t`This server's disk`}</option>
            <option value="s3">{t`S3 compatible bucket`}</option>
          </Select>
        </Field>
        {kind === "s3" && (
          <>
            <Field
              label={t`Endpoint`}
              htmlFor={ids.endpoint}
              error={fieldMessageOf(save.error, "config.endpoint")}
              hint={t`Leave empty for Amazon S3.`}
            >
              <Input
                id={ids.endpoint}
                type="url"
                autoComplete="off"
                placeholder="https://s3.example.com"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t`Bucket`} htmlFor={ids.bucket} error={fieldMessageOf(save.error, "config.bucket")}>
                <Input
                  id={ids.bucket}
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={bucket}
                  onChange={(event) => setBucket(event.target.value)}
                />
              </Field>
              <Field label={t`Region`} htmlFor={ids.region} error={fieldMessageOf(save.error, "config.region")}>
                <Input
                  id={ids.region}
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={region}
                  onChange={(event) => setRegion(event.target.value)}
                />
              </Field>
            </div>
            <Field
              label={t`Folder (optional)`}
              htmlFor={ids.folder}
              error={fieldMessageOf(save.error, "config.folder")}
            >
              <Input
                id={ids.folder}
                autoComplete="off"
                spellCheck={false}
                value={folder}
                onChange={(event) => setFolder(event.target.value)}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t`Access key ID`}
                htmlFor={ids.key}
                error={fieldMessageOf(save.error, "credentials.accessKeyId")}
                hint={storage.hasCredentials ? t`Leave both empty to keep the saved credentials.` : undefined}
              >
                <Input
                  id={ids.key}
                  autoComplete="off"
                  spellCheck={false}
                  value={accessKeyId}
                  onChange={(event) => setAccessKeyId(event.target.value)}
                />
              </Field>
              <Field
                label={t`Secret access key`}
                htmlFor={ids.secret}
                error={fieldMessageOf(save.error, "credentials.secretAccessKey")}
              >
                <Input
                  id={ids.secret}
                  type="password"
                  autoComplete="new-password"
                  value={secretAccessKey}
                  onChange={(event) => setSecretAccessKey(event.target.value)}
                />
              </Field>
            </div>
            <Notice tone="info">
              <Trans>
                Uploads from the dashboard go through this server, so the bucket needs no CORS rule for them. Saving the
                storage asks you to verify it again.
              </Trans>
            </Notice>
          </>
        )}
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending} disabled={!isValid}>
            <Trans>Save storage</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function StorageHint({ storage }: { storage: ArtifactStorage }) {
  if (storage.kind === "s3" && storage.verifiedAt === null) {
    return <Trans>Verify the bucket before you upload files: it writes, reads and deletes a test object.</Trans>;
  }
  if (storage.verifiedAt !== null) {
    return <Trans>Last verified {formatDateTime(storage.verifiedAt)}.</Trans>;
  }
  return <Trans>Files are kept on the disk of this server.</Trans>;
}

export function StorageCard() {
  const { t } = useLingui();
  const canEdit = useCan("artifact_storage:manage");
  const queryClient = useQueryClient();
  const storage = useQuery(artifactStorageQuery());
  const [isEditing, setIsEditing] = useState(false);
  const verify = useMutation({
    gcTime: 0,
    mutationFn: () => api<ArtifactStorage>("POST", "/v1/artifact-storage/verify"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ARTIFACTS_KEY }),
  });
  const data = storage.data;
  if (!data) {
    return null;
  }
  const isVerified = data.verifiedAt !== null;
  return (
    <section
      aria-label={t`File storage`}
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4"
    >
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-medium text-sm">
          {data.kind === "s3" ? t`S3 compatible bucket` : t`This server's disk`}
          {data.kind === "s3" && data.config && (
            <code translate="no" className="break-all font-mono text-muted-foreground text-xs">
              {data.config.bucket}
            </code>
          )}
          {data.kind === "s3" && (
            <Badge tone={isVerified ? "success" : "warning"} hasGlyph>
              {isVerified ? t`Verified` : t`Not verified`}
            </Badge>
          )}
        </p>
        <p className="text-muted-foreground text-xs">
          <StorageHint storage={data} />
        </p>
        <FormError error={verify.error} />
      </div>
      {canEdit && (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" isLoading={verify.isPending} onClick={() => verify.mutate()}>
            <Trans>Verify</Trans>
          </Button>
          <Button variant="outline" size="sm" onClick={() => setIsEditing(true)}>
            <Trans>Change storage</Trans>
          </Button>
        </div>
      )}
      <StorageDialog storage={data} open={isEditing} onClose={() => setIsEditing(false)} />
    </section>
  );
}
