import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { formatTime } from "@marquekey/ui/format.ts";
import { Meter } from "@marquekey/ui/meter.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { isCountInvalid } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { pollUntil } from "../infra/poll.ts";
import { useProductCatalog } from "../infra/product-catalog.ts";
import {
  BULK_ACTIONS,
  type BulkActionType,
  type BulkFormState,
  type BulkOperation,
  type BulkPreview,
  bulkActionOf,
  bulkSelectionOf,
  missingText,
  progressText,
} from "./licenses.bulk.model.ts";
import { useNames } from "./licenses.names.tsx";
import { LICENSES_KEY, type LicenseFilters } from "./licenses.queries.ts";

const POLL_MS = 1500;

const INITIAL: BulkFormState = { type: "addFeatures", features: [], limits: {}, removedLimits: [], planId: "" };

function toggled(list: string[], code: string, checked: boolean): string[] {
  return checked ? [...list, code] : list.filter((item) => item !== code);
}

export function BulkDialog({
  open,
  onClose,
  productId,
  filters,
  selectedIds,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  productId: string;
  filters: LicenseFilters;
  selectedIds: string[];
  onApplied: () => void;
}) {
  const canManage = useCan("licenses:manage");
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const names = useNames();
  const typeId = useId();
  const planId = useId();
  const catalog = useProductCatalog(productId, open);
  const features = catalog.features.filter((feature) => !feature.archivedAt);
  const limits = catalog.limits.items.filter((limit) => !limit.archivedAt);
  const [form, setForm] = useState<BulkFormState>(INITIAL);
  const [operationId, setOperationId] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const { selection, isFilterOnly, unsupported } = bulkSelectionOf(productId, filters, selectedIds);
  const action = bulkActionOf(form);
  const labels: Record<BulkActionType, string> = {
    addFeatures: t`Add features`,
    removeFeatures: t`Remove features`,
    setLimits: t`Set limits`,
    removeLimits: t`Remove limit changes`,
    changePlan: t`Change plan`,
    suspend: t`Suspend`,
    resume: t`Resume`,
  };
  const update = (patch: Partial<BulkFormState>) => {
    preview.reset();
    apply.reset();
    setForm((current) => ({ ...current, ...patch }));
  };
  const preview = useMutation({
    mutationFn: () => api<BulkPreview>("POST", "/v1/licenses/bulk/preview", { selection, action }),
  });
  const apply = useMutation({
    mutationFn: (token: string) =>
      api<BulkOperation>("POST", "/v1/licenses/bulk", { previewToken: token }, { "idempotency-key": idempotencyKey }),
    onSuccess: (operation) => setOperationId(operation.id),
  });
  const progress = useQuery({
    queryKey: [...LICENSES_KEY, "bulk", operationId],
    queryFn: () => api<BulkOperation>("GET", `/v1/licenses/bulk/${operationId}`),
    enabled: operationId !== null,
    refetchInterval: pollUntil<BulkOperation>((operation) => operation.status === "completed", POLL_MS),
  });
  const operation = progress.data ?? apply.data;
  const isDone = operation?.status === "completed";
  const close = () => {
    if (isDone) {
      void queryClient.invalidateQueries({ queryKey: LICENSES_KEY });
      onApplied();
    }
    preview.reset();
    apply.reset();
    setForm(INITIAL);
    setOperationId(null);
    setIdempotencyKey(crypto.randomUUID());
    onClose();
  };
  const isStale = apply.error instanceof ApiError && apply.error.code === "bulk_selection_changed";
  const plans = names.plans.filter((plan) => plan.productId === productId && !plan.archivedAt);
  const scopeText = isFilterOnly
    ? t`Every license that matches the current plan and status filters`
    : plural(selectedIds.length, { one: "# selected license", other: "# selected licenses" });
  return (
    <Dialog
      open={open}
      onClose={close}
      size="screen"
      title={t`Change many licenses`}
      description={t`Pick a change, check what it would do, then apply it. Instances get the new terms on their next refresh; no new keys.`}
    >
      <div className="flex min-h-0 flex-col gap-5 overflow-y-auto">
        <p className="text-sm">
          <span className="font-medium">
            <Trans>Applies to:</Trans>
          </span>{" "}
          {scopeText}
        </p>
        {unsupported.length > 0 && (
          <Notice tone="warning">
            <Trans>
              Search, ending, over-limit and customer filters cannot select licenses for a bulk change. Tick the
              licenses in the list instead, or clear those filters.
            </Trans>
          </Notice>
        )}
        {!isDone && (
          <>
            <Field label={t`Change`} htmlFor={typeId} error={fieldMessageOf(preview.error, "action.type")}>
              <Select
                id={typeId}
                value={form.type}
                onChange={(e) => update({ type: e.target.value as BulkActionType })}
              >
                {BULK_ACTIONS.map((type) => (
                  <option key={type} value={type}>
                    {labels[type]}
                  </option>
                ))}
              </Select>
            </Field>
            {(form.type === "addFeatures" || form.type === "removeFeatures") && (
              <fieldset className="grid gap-x-4 sm:grid-cols-2">
                <legend className="mb-1 font-medium text-sm">
                  <Trans>Features</Trans>
                </legend>
                {features.map((feature) => (
                  <Checkbox
                    key={feature.id}
                    label={
                      <code translate="no" className="font-mono text-xs">
                        {feature.code}
                      </code>
                    }
                    checked={form.features.includes(feature.code)}
                    onChange={(e) => update({ features: toggled(form.features, feature.code, e.target.checked) })}
                  />
                ))}
              </fieldset>
            )}
            {form.type === "setLimits" && (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 font-medium text-sm">
                  <Trans>Limits to set</Trans>
                </legend>
                {limits.map((limit) => (
                  <div key={limit.id} className="flex flex-wrap items-center justify-between gap-3">
                    <label htmlFor={`bulk-limit-${limit.id}`}>
                      <code translate="no" className="font-mono text-xs">
                        {limit.code}
                      </code>
                    </label>
                    <Input
                      id={`bulk-limit-${limit.id}`}
                      className="w-32"
                      inputMode="numeric"
                      autoComplete="off"
                      aria-invalid={isCountInvalid(form.limits[limit.code] ?? "") || undefined}
                      value={form.limits[limit.code] ?? ""}
                      onChange={(e) => update({ limits: { ...form.limits, [limit.code]: e.target.value } })}
                    />
                    {isCountInvalid(form.limits[limit.code] ?? "") && (
                      <p className="w-full text-destructive text-xs">
                        <Trans>Write a whole number with no separators, like 1000.</Trans>
                      </p>
                    )}
                  </div>
                ))}
              </fieldset>
            )}
            {form.type === "removeLimits" && (
              <fieldset className="grid gap-x-4 sm:grid-cols-2">
                <legend className="mb-1 font-medium text-sm">
                  <Trans>Limit changes to remove, so the plan value applies again</Trans>
                </legend>
                {limits.map((limit) => (
                  <Checkbox
                    key={limit.id}
                    label={
                      <code translate="no" className="font-mono text-xs">
                        {limit.code}
                      </code>
                    }
                    checked={form.removedLimits.includes(limit.code)}
                    onChange={(e) =>
                      update({ removedLimits: toggled(form.removedLimits, limit.code, e.target.checked) })
                    }
                  />
                ))}
              </fieldset>
            )}
            {form.type === "changePlan" && (
              <Field label={t`New plan`} htmlFor={planId} error={fieldMessageOf(preview.error, "action.planId")}>
                <Select id={planId} value={form.planId} onChange={(e) => update({ planId: e.target.value })}>
                  <option value="">{t`Choose a plan`}</option>
                  {plans.map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <div>
              <Button
                variant="outline"
                disabled={!canManage || action === null || unsupported.length > 0}
                isLoading={preview.isPending}
                onClick={() => preview.mutate()}
              >
                <Trans>Check what would change</Trans>
              </Button>
            </div>
            <FormError error={preview.error} />
          </>
        )}
        {preview.data && !operation && (
          <section aria-label={t`Preview`} className="flex flex-col gap-3 rounded-xl border bg-muted/40 p-4">
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">
                  <Trans>Selected</Trans>
                </dt>
                <dd className="font-semibold text-xl tabular-nums">{preview.data.total}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">
                  <Trans>Would change</Trans>
                </dt>
                <dd className="font-semibold text-xl tabular-nums">{preview.data.willChange}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">
                  <Trans>Already so</Trans>
                </dt>
                <dd className="font-semibold text-xl tabular-nums">{preview.data.unchanged}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">
                  <Trans>Would fail</Trans>
                </dt>
                <dd className="font-semibold text-xl tabular-nums">{preview.data.failures.length}</dd>
              </div>
            </dl>
            {preview.data.missing > 0 && (
              <p className="text-muted-foreground text-sm">{missingText(preview.data.missing)}</p>
            )}
            {preview.data.failures.length > 0 && (
              <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-sm">
                {preview.data.failures.map((failure) => (
                  <li key={failure.licenseId}>
                    <code translate="no" className="font-mono text-xs">
                      {failure.licenseId}
                    </code>
                    : {failure.message}
                  </li>
                ))}
              </ul>
            )}
            <p className="text-muted-foreground text-xs">
              <Trans>This preview is valid until {formatTime(preview.data.expiresAt)}.</Trans>
            </p>
            {isStale && (
              <Notice tone="warning">
                <Trans>The selection changed since the preview. Check what would change again.</Trans>
              </Notice>
            )}
            {!isStale && <FormError error={apply.error} />}
            <div className="flex justify-end">
              <Button
                disabled={!canManage || preview.data.willChange === 0}
                isLoading={apply.isPending}
                onClick={() => preview.data && apply.mutate(preview.data.previewToken)}
              >
                {plural(preview.data.willChange, { one: "Apply to # license", other: "Apply to # licenses" })}
              </Button>
            </div>
          </section>
        )}
        {operation && (
          <section
            aria-label={t`Progress`}
            className="flex flex-col gap-3 rounded-xl border bg-muted/40 p-4"
            aria-live="polite"
          >
            <Meter
              value={operation.total === 0 ? 100 : Math.round((operation.processed / operation.total) * 100)}
              label={t`Progress of the change`}
            />
            <p className="text-sm">
              {isDone ? (
                <Trans>
                  Done. {operation.changed} changed, {operation.unchanged} already so, {operation.failed} failed.
                </Trans>
              ) : (
                progressText(operation.processed, operation.total)
              )}
            </p>
            {operation.failures.length > 0 && (
              <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-sm">
                {operation.failures.map((failure) => (
                  <li key={failure.licenseId}>
                    <code translate="no" className="font-mono text-xs">
                      {failure.licenseId}
                    </code>
                    : {failure.message}
                  </li>
                ))}
              </ul>
            )}
            <FormError error={progress.error} />
            {isDone && (
              <Button className="self-end" onClick={close}>
                <Trans>Done</Trans>
              </Button>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
