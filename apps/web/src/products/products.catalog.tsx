import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Blocks, Gauge } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { downloadFile } from "../infra/download.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import {
  type CatalogFile,
  type Feature,
  featuresQuery,
  type Labels,
  type Limit,
  limitsQuery,
  PRODUCTS_KEY,
  schemasQuery,
} from "./products.queries.ts";

const CATALOG_EXAMPLE = JSON.stringify({ v: 1, features: [], limits: [] });

const LOCALE_FIELDS = ["en", "es", "pt-BR"] as const;

function cleanLabels(labels: Labels): Labels {
  const clean: Labels = {};
  for (const locale of LOCALE_FIELDS) {
    const value = labels[locale]?.trim();
    if (value) {
      clean[locale] = value;
    }
  }
  return clean;
}

function LabelFields({ labels, onChange }: { labels: Labels; onChange: (labels: Labels) => void }) {
  const { t } = useLingui();
  const prefix = useId();
  return (
    <fieldset className="grid gap-3 sm:grid-cols-3">
      <legend className="mb-1 font-medium text-sm">
        <Trans>Display names</Trans>
      </legend>
      {LOCALE_FIELDS.map((locale) => (
        <Field key={locale} label={locale} htmlFor={`${prefix}-${locale}`}>
          <Input
            id={`${prefix}-${locale}`}
            maxLength={100}
            autoComplete="off"
            aria-label={t`Display name in ${locale}`}
            value={labels[locale] ?? ""}
            onChange={(event) => onChange({ ...labels, [locale]: event.target.value })}
          />
        </Field>
      ))}
    </fieldset>
  );
}

function useCatalogInvalidate() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: PRODUCTS_KEY });
}

function FeatureDialog({
  productId,
  feature,
  open,
  onClose,
}: {
  productId: string;
  feature: Feature | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canWrite = useCan("catalog:manage", "write", "live", productId);
  const invalidate = useCatalogInvalidate();
  const codeId = useId();
  const [code, setCode] = useState("");
  const [labels, setLabels] = useState<Labels>({});
  const [sellable, setSellable] = useState(true);
  const [seed, setSeed] = useState<string | null>(null);
  const key = feature?.id ?? "new";
  if (open && seed !== key) {
    setSeed(key);
    setCode(feature?.code ?? "");
    setLabels(feature?.labels ?? {});
    setSellable(feature?.sellable ?? true);
  }
  const save = useMutation({
    mutationFn: () =>
      feature
        ? api("PATCH", `/v1/features/${feature.id}`, { labels: cleanLabels(labels), sellable })
        : api("POST", `/v1/products/${productId}/features`, { code, labels: cleanLabels(labels), sellable }),
    onSuccess: async () => {
      await invalidate();
      close();
    },
  });
  const close = () => {
    setSeed(null);
    save.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={feature ? t`Edit feature` : t`New feature`}
      description={t`A feature is something a license can switch on, like "sso" or "reports".`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t`Code`}
          htmlFor={codeId}
          error={fieldMessageOf(save.error, "code")}
          hint={t`Letters, numbers, dots, dashes and underscores. The code goes into license documents and cannot change.`}
        >
          <Input
            id={codeId}
            required
            disabled={feature !== null}
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <LabelFields labels={labels} onChange={setLabels} />
        <Checkbox
          label={t`Plans with "all features" include it`}
          checked={sellable}
          onChange={(e) => setSellable(e.target.checked)}
        />
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canWrite} isLoading={save.isPending}>
            <Trans>Save feature</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function LimitDialog({
  productId,
  limit,
  features,
  open,
  onClose,
}: {
  productId: string;
  limit: Limit | null;
  features: Feature[];
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canWrite = useCan("catalog:manage", "write", "live", productId);
  const invalidate = useCatalogInvalidate();
  const codeId = useId();
  const unitId = useId();
  const featureId = useId();
  const [code, setCode] = useState("");
  const [unit, setUnit] = useState("");
  const [featureCode, setFeatureCode] = useState("");
  const [labels, setLabels] = useState<Labels>({});
  const [seed, setSeed] = useState<string | null>(null);
  const key = limit?.id ?? "new";
  if (open && seed !== key) {
    setSeed(key);
    setCode(limit?.code ?? "");
    setUnit(limit?.unit ?? "");
    setFeatureCode(limit?.featureCode ?? "");
    setLabels(limit?.labels ?? {});
  }
  const save = useMutation({
    mutationFn: () =>
      limit
        ? api("PATCH", `/v1/limits/${limit.id}`, { unit: unit.trim() || null, labels: cleanLabels(labels) })
        : api("POST", `/v1/products/${productId}/limits`, {
            code,
            unit: unit.trim() || null,
            featureCode: featureCode || null,
            labels: cleanLabels(labels),
          }),
    onSuccess: async () => {
      await invalidate();
      close();
    },
  });
  const close = () => {
    setSeed(null);
    save.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={limit ? t`Edit limit` : t`New limit`}
      description={t`A limit is a number a license caps, like seats or servers.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t`Code`} htmlFor={codeId} error={fieldMessageOf(save.error, "code")}>
          <Input
            id={codeId}
            required
            disabled={limit !== null}
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={t`Unit`}
            htmlFor={unitId}
            error={fieldMessageOf(save.error, "unit")}
            hint={t`Optional, like "seats".`}
          >
            <Input
              id={unitId}
              maxLength={32}
              autoComplete="off"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
            />
          </Field>
          <Field
            label={t`Belongs to feature`}
            htmlFor={featureId}
            error={fieldMessageOf(save.error, "featureCode")}
            hint={t`The limit only applies when that feature is on.`}
          >
            <Select
              id={featureId}
              disabled={limit !== null}
              value={featureCode}
              onChange={(e) => setFeatureCode(e.target.value)}
            >
              <option value="">{t`No feature`}</option>
              {features
                .filter((feature) => !feature.archivedAt)
                .map((feature) => (
                  <option key={feature.id} value={feature.code}>
                    {feature.code}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        <LabelFields labels={labels} onChange={setLabels} />
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canWrite} isLoading={save.isPending}>
            <Trans>Save limit</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ArchiveButton({
  kind,
  id,
  isArchived,
  productId,
}: {
  kind: "features" | "limits";
  id: string;
  isArchived: boolean;
  productId: string;
}) {
  const { t } = useLingui();
  const canWrite = useCan("catalog:manage", "write", "live", productId);
  const [mode] = useMode();
  const [isArchiving, setIsArchiving] = useState(false);
  const invalidate = useCatalogInvalidate();
  const toggle = useMutation({
    mutationFn: () => api("POST", `/v1/${kind}/${id}/${isArchived ? "unarchive" : "archive"}`),
    onSuccess: invalidate,
  });
  return (
    <>
      {canWrite && (
        <Button
          variant="ghost"
          size="sm"
          isLoading={toggle.isPending}
          onClick={() => (mode === "live" && !isArchived ? setIsArchiving(true) : toggle.mutate())}
        >
          {isArchived ? <Trans>Restore</Trans> : <Trans>Archive</Trans>}
        </Button>
      )}
      <ConfirmDialog
        open={isArchiving}
        onClose={() => setIsArchiving(false)}
        title={kind === "features" ? t`Archive this live feature?` : t`Archive this live limit?`}
        description={t`It can no longer be added to plans or licenses. What already uses it is not changed.`}
        confirmLabel={t`Archive`}
        onConfirm={() => toggle.mutate()}
      />
      {toggle.error && <FormError error={toggle.error} />}
    </>
  );
}

export function CatalogItems({ productId }: { productId: string }) {
  const { t } = useLingui();
  const canWrite = useCan("catalog:manage", "write", "live", productId);
  const features = useInfiniteQuery(featuresQuery(productId));
  const limits = useInfiniteQuery(limitsQuery(productId));
  const [editingFeature, setEditingFeature] = useState<Feature | null | undefined>(undefined);
  const [editingLimit, setEditingLimit] = useState<Limit | null | undefined>(undefined);
  const featureItems = itemsOf(features.data);
  const limitItems = itemsOf(limits.data);
  return (
    <>
      <ListCard
        title={t`Features`}
        description={t`What a license can switch on.`}
        action={
          canWrite && (
            <Button size="sm" onClick={() => setEditingFeature(null)}>
              <Trans>New feature</Trans>
            </Button>
          )
        }
      >
        <Table label={t`Features`}>
          <TableHead>
            <tr>
              <Th>
                <Trans>Code</Trans>
              </Th>
              <Th>
                <Trans>Name</Trans>
              </Th>
              <Th>
                <Trans>In "all features"</Trans>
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
              columns={4}
              isLoading={features.isPending}
              error={features.error}
              isEmpty={featureItems.length === 0}
              emptyIcon={Blocks}
              emptyTitle={t`No features yet`}
              emptyDescription={t`Add the features your plans and licenses can turn on.`}
            />
            {featureItems.map((feature) => (
              <TableRow key={feature.id}>
                <Td>
                  <code translate="no" className="font-mono text-xs">
                    {feature.code}
                  </code>
                  {feature.archivedAt && (
                    <Badge tone="neutral" className="ml-2">
                      <Trans>Archived</Trans>
                    </Badge>
                  )}
                </Td>
                <Td>{feature.labels.en ?? "-"}</Td>
                <Td>{feature.sellable ? <Trans>Yes</Trans> : <Trans>No</Trans>}</Td>
                <Td align="end" className="whitespace-nowrap">
                  {canWrite && (
                    <Button variant="ghost" size="sm" onClick={() => setEditingFeature(feature)}>
                      <Trans>Edit</Trans>
                    </Button>
                  )}
                  <ArchiveButton
                    kind="features"
                    id={feature.id}
                    isArchived={feature.archivedAt !== null}
                    productId={productId}
                  />
                </Td>
              </TableRow>
            ))}
          </tbody>
        </Table>
        <LoadMore list={features} />
      </ListCard>
      <ListCard
        title={t`Limits`}
        description={t`Numbers a license can cap.`}
        action={
          canWrite && (
            <Button size="sm" onClick={() => setEditingLimit(null)}>
              <Trans>New limit</Trans>
            </Button>
          )
        }
      >
        <Table label={t`Limits`}>
          <TableHead>
            <tr>
              <Th>
                <Trans>Code</Trans>
              </Th>
              <Th>
                <Trans>Unit</Trans>
              </Th>
              <Th>
                <Trans>Feature</Trans>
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
              columns={4}
              isLoading={limits.isPending}
              error={limits.error}
              isEmpty={limitItems.length === 0}
              emptyIcon={Gauge}
              emptyTitle={t`No limits yet`}
              emptyDescription={t`Add limits like seats or servers to cap in plans.`}
            />
            {limitItems.map((limit) => (
              <TableRow key={limit.id}>
                <Td>
                  <code translate="no" className="font-mono text-xs">
                    {limit.code}
                  </code>
                  {limit.archivedAt && (
                    <Badge tone="neutral" className="ml-2">
                      <Trans>Archived</Trans>
                    </Badge>
                  )}
                </Td>
                <Td>{limit.unit ?? "-"}</Td>
                <Td>{limit.featureCode ?? "-"}</Td>
                <Td align="end" className="whitespace-nowrap">
                  {canWrite && (
                    <Button variant="ghost" size="sm" onClick={() => setEditingLimit(limit)}>
                      <Trans>Edit</Trans>
                    </Button>
                  )}
                  <ArchiveButton
                    kind="limits"
                    id={limit.id}
                    isArchived={limit.archivedAt !== null}
                    productId={productId}
                  />
                </Td>
              </TableRow>
            ))}
          </tbody>
        </Table>
        <LoadMore list={limits} />
      </ListCard>
      <FeatureDialog
        productId={productId}
        feature={editingFeature ?? null}
        open={editingFeature !== undefined}
        onClose={() => setEditingFeature(undefined)}
      />
      <LimitDialog
        productId={productId}
        limit={editingLimit ?? null}
        features={featureItems}
        open={editingLimit !== undefined}
        onClose={() => setEditingLimit(undefined)}
      />
    </>
  );
}

export function MetadataSchemaCard({ productId }: { productId: string }) {
  const { t } = useLingui();
  const canWrite = useCan("metadata_schemas:manage", "write", "live", productId);
  const invalidate = useCatalogInvalidate();
  const schemas = useQuery(schemasQuery(productId));
  const latest = schemas.data?.data[0];
  const [draft, setDraft] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const text = draft ?? (latest ? JSON.stringify(latest.schema, null, 2) : "");
  const save = useMutation({
    mutationFn: (schema: unknown) => api("POST", `/v1/products/${productId}/metadata-schemas`, { schema }),
    onSuccess: async () => {
      setDraft(null);
      await invalidate();
    },
  });
  const textId = useId();
  return (
    <ListCard
      title={t`Metadata schema`}
      description={t`Shape of the metadata plans and licenses can carry. Only types, enum, minimum, maximum, maxLength, items, required and properties are accepted.`}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          try {
            setParseError(null);
            save.mutate(JSON.parse(text));
          } catch {
            setParseError(t`This is not valid JSON.`);
          }
        }}
      >
        <Field
          label={t`Schema (JSON)`}
          htmlFor={textId}
          hint={latest ? t`Current version: ${latest.version}` : t`No schema yet.`}
        >
          <Textarea
            id={textId}
            isCode
            rows={10}
            spellCheck={false}
            readOnly={!canWrite}
            value={text}
            onChange={(e) => setDraft(e.target.value)}
          />
        </Field>
        {parseError && (
          <p role="alert" className="text-destructive text-sm">
            {parseError}
          </p>
        )}
        <FormError error={save.error} />
        {save.isSuccess && draft === null && (
          <Notice>
            <Trans>Schema saved as a new version.</Trans>
          </Notice>
        )}
        {canWrite && (
          <div className="flex justify-end">
            <Button type="submit" disabled={draft === null || text.trim() === ""} isLoading={save.isPending}>
              <Trans>Save new version</Trans>
            </Button>
          </div>
        )}
      </form>
    </ListCard>
  );
}

export function PruneImportDialog({
  catalog,
  importFile,
  onClose,
}: {
  catalog: unknown;
  importFile: { error: unknown; isPending: boolean; mutate: (catalog: unknown) => void };
  onClose: () => void;
}) {
  const { t } = useLingui();
  return (
    <ConfirmDialog
      open={catalog !== null}
      onClose={onClose}
      title={t`Import and archive what is not in the file?`}
      description={t`Everything in the catalog that is missing from the file will be archived.`}
      confirmLabel={t`Import and archive`}
      onConfirm={() => importFile.mutate(catalog)}
      isPending={importFile.isPending}
      error={importFile.error}
    />
  );
}

export function CatalogTransfer({ productId, slug }: { productId: string; slug: string }) {
  const { t } = useLingui();
  const canWrite = useCan("catalog:manage", "write", "live", productId);
  const invalidate = useCatalogInvalidate();
  const fileId = useId();
  const [prune, setPrune] = useState(false);
  const [text, setText] = useState("");
  const [parseError, setParseError] = useState<string | null>(null);
  const [pending, setPending] = useState<unknown>(null);
  const exportFile = useMutation({
    mutationFn: () => api<CatalogFile>("GET", `/v1/products/${productId}/catalog`),
    onSuccess: (catalog) => {
      downloadFile(`${slug}-catalog.json`, JSON.stringify(catalog, null, 2), "application/json");
    },
  });
  const importFile = useMutation({
    mutationFn: (catalog: unknown) =>
      api<Record<string, unknown>>("PUT", `/v1/products/${productId}/catalog${prune ? "?prune=true" : ""}`, catalog),
    onSuccess: async () => {
      setPending(null);
      await invalidate();
    },
  });
  return (
    <ListCard
      title={t`Import and export`}
      description={t`Keep the catalog in your repository: export it as JSON, or import a file to create and update features, limits and the schema in one step.`}
      action={
        <Button size="sm" variant="outline" isLoading={exportFile.isPending} onClick={() => exportFile.mutate()}>
          <Trans>Export catalog</Trans>
        </Button>
      }
    >
      {canWrite && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              setParseError(null);
              const catalog: unknown = JSON.parse(text);
              if (prune) {
                setPending(catalog);
              } else {
                importFile.mutate(catalog);
              }
            } catch {
              setParseError(t`This is not valid JSON.`);
            }
          }}
        >
          <Field label={t`Catalog file (JSON)`} htmlFor={fileId}>
            <Textarea
              id={fileId}
              isCode
              rows={6}
              spellCheck={false}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={CATALOG_EXAMPLE}
            />
          </Field>
          <Checkbox
            label={t`Archive items that are not in the file`}
            checked={prune}
            onChange={(e) => setPrune(e.target.checked)}
          />
          {parseError && (
            <p role="alert" className="text-destructive text-sm">
              {parseError}
            </p>
          )}
          <FormError error={(pending === null ? importFile.error : null) ?? exportFile.error} />
          {importFile.isSuccess && (
            <Notice>
              <Trans>Catalog imported.</Trans>
            </Notice>
          )}
          <div className="flex justify-end">
            <Button type="submit" disabled={text.trim() === ""} isLoading={importFile.isPending}>
              <Trans>Import catalog</Trans>
            </Button>
          </div>
        </form>
      )}
      <PruneImportDialog
        catalog={pending}
        importFile={importFile}
        onClose={() => {
          setPending(null);
          importFile.reset();
        }}
      />
    </ListCard>
  );
}
