import { Trans, useLingui } from "@lingui/react/macro";
import { LOCALES } from "@marquekey/i18n";
import { formatMoney, parseMoney, toDecimalString } from "@marquekey/platform/money";
import { ApiError, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice, SuggestInput } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { MeteringStripeProblem, MeterPriceField } from "../enterprise/metering/metering.price.tsx";
import { isCountInvalid, optionalCount } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useMode } from "../infra/mode.ts";
import { useAllItems } from "../infra/paged.ts";
import { plansQuery } from "../plans/plans.queries.ts";
import { METERS_KEY, type Meter, type MeterLabels, meterKeysQuery } from "./meters.queries.ts";

const KEY = /^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$/;

function textOf(labels: MeterLabels): MeterLabels {
  return Object.fromEntries(Object.entries(labels).filter(([, text]) => text && text.trim() !== "")) as MeterLabels;
}

function LabelFields({
  legend,
  values,
  onChange,
}: {
  legend: string;
  values: MeterLabels;
  onChange: (next: MeterLabels) => void;
}) {
  const base = useId();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-medium text-sm">{legend}</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {LOCALES.map(({ code, name }) => (
          <div key={code} className="flex flex-col gap-1">
            <label htmlFor={`${base}-${code}`} className="text-muted-foreground text-xs" translate="no">
              {name}
            </label>
            <Input
              id={`${base}-${code}`}
              maxLength={80}
              autoComplete="off"
              value={values[code] ?? ""}
              onChange={(event) => onChange({ ...values, [code]: event.target.value })}
            />
          </div>
        ))}
      </div>
    </fieldset>
  );
}

interface Draft {
  key: string;
  labels: MeterLabels;
  unitLabels: MeterLabels;
  included: string;
  price: string;
  min: string;
  max: string;
  adjustNextPeriod: boolean;
  billFinalPeriod: boolean;
  holdOnDispute: boolean;
  floorFromLimit: boolean;
}

function draftOf(meter: Meter | null, currency: string): Draft {
  return {
    key: meter?.key ?? "",
    labels: meter?.labels ?? {},
    unitLabels: meter?.unitLabels ?? {},
    included: meter?.includedDefault == null ? "" : String(meter.includedDefault),
    price: toDecimalString(meter?.unitAmount ?? null, currency),
    min: String(meter?.minQuantity ?? 0),
    max: meter?.maxQuantity == null ? "" : String(meter.maxQuantity),
    adjustNextPeriod: meter?.adjustNextPeriod ?? true,
    billFinalPeriod: meter?.billFinalPeriod ?? true,
    holdOnDispute: meter?.holdOnDispute ?? false,
    floorFromLimit: meter?.floorFromLimit ?? false,
  };
}

function UnlimitedNotice({ productId, draftKey }: { productId: string; draftKey: string }) {
  const { complete, items } = useAllItems(plansQuery(productId, false));
  if (!complete || !KEY.test(draftKey)) {
    return null;
  }
  const unlimited = items.filter(
    (plan) => !plan.isSystem && plan.kind === "license" && plan.limits[draftKey] === undefined,
  );
  if (unlimited.length === 0) {
    return null;
  }
  const names = unlimited.map((plan) => plan.name).join(", ");
  return (
    <Notice tone="warning">
      <Trans>
        These plans do not limit <code translate="no">{draftKey}</code>, so whatever goes past the included units of the
        meter is billed as excess: <span translate="no">{names}</span>. Add it as a limit to those plans, or leave this
        meter without a price.
      </Trans>
    </Notice>
  );
}

function BillingOptions({ draft, onChange }: { draft: Draft; onChange: (next: Partial<Draft>) => void }) {
  const { t } = useLingui();
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border p-3">
      <legend className="px-1 font-medium text-sm">
        <Trans>Billing options</Trans>
      </legend>
      <Checkbox
        label={t`Adjust the prepaid quantity from the next period`}
        checked={draft.adjustNextPeriod}
        onChange={(event) => onChange({ adjustNextPeriod: event.target.checked })}
      />
      <Checkbox
        label={t`Bill the last period when a license ends`}
        checked={draft.billFinalPeriod}
        onChange={(event) => onChange({ billFinalPeriod: event.target.checked })}
      />
      <Checkbox
        label={t`Wait for a disputed period to be resolved before billing it`}
        checked={draft.holdOnDispute}
        onChange={(event) => onChange({ holdOnDispute: event.target.checked })}
      />
      <Checkbox
        label={t`Never prepay less than the limit of the plan`}
        checked={draft.floorFromLimit}
        onChange={(event) => onChange({ floorFromLimit: event.target.checked })}
      />
    </fieldset>
  );
}

function QuantityFields({
  draft,
  currency,
  isPriceChanged,
  error,
  onChange,
}: {
  draft: Draft;
  currency: string;
  isPriceChanged: boolean;
  error: unknown;
  onChange: (next: Partial<Draft>) => void;
}) {
  const { t } = useLingui();
  const ids = { included: useId(), price: useId(), min: useId(), max: useId() };
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field
        label={t`Included units`}
        htmlFor={ids.included}
        error={fieldMessageOf(error, "includedDefault")}
        hint={t`What a plan includes when it does not set its own limit.`}
      >
        <Input
          id={ids.included}
          type="number"
          min={0}
          inputMode="numeric"
          value={draft.included}
          onChange={(event) => onChange({ included: event.target.value })}
        />
      </Field>
      <MeterPriceField
        id={ids.price}
        value={draft.price}
        currency={currency}
        isChanged={isPriceChanged}
        onChange={(price) => onChange({ price })}
        error={fieldMessageOf(error, "unitAmount")}
      />
      <Field
        label={t`Minimum quantity`}
        htmlFor={ids.min}
        error={fieldMessageOf(error, "minQuantity")}
        hint={t`Units prepaid in every period.`}
      >
        <Input
          id={ids.min}
          type="number"
          min={0}
          inputMode="numeric"
          value={draft.min}
          onChange={(event) => onChange({ min: event.target.value })}
        />
      </Field>
      <Field
        label={t`Maximum quantity`}
        htmlFor={ids.max}
        error={fieldMessageOf(error, "maxQuantity")}
        hint={t`Empty means no ceiling.`}
      >
        <Input
          id={ids.max}
          type="number"
          min={0}
          inputMode="numeric"
          value={draft.max}
          onChange={(event) => onChange({ max: event.target.value })}
        />
      </Field>
    </div>
  );
}

function KeyField({
  meter,
  value,
  suggestions,
  error,
  onChange,
}: {
  meter: Meter | null;
  value: string;
  suggestions: readonly string[];
  error: unknown;
  onChange: (next: string) => void;
}) {
  const { t } = useLingui();
  const keyId = useId();
  return (
    <Field
      label={t`Counter key`}
      htmlFor={keyId}
      error={fieldMessageOf(error, "key")}
      hint={
        meter
          ? t`The key identifies the counter and cannot change.`
          : t`Pick a counter your app already reports or type its key.`
      }
    >
      <SuggestInput
        id={keyId}
        required
        autoComplete="off"
        spellCheck={false}
        suggestions={suggestions}
        placeholder="seats"
        disabled={meter !== null}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function MeterForm({
  productId,
  currency,
  meter,
  existingKeys,
  onClose,
}: {
  productId: string;
  currency: string;
  meter: Meter | null;
  existingKeys: readonly string[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [mode] = useMode();
  const seen = useQuery({ ...meterKeysQuery(mode, productId), enabled: meter === null });
  const [draft, setDraft] = useState(() => draftOf(meter, currency));
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const unitAmount = draft.price.trim() === "" ? null : parseMoney(draft.price, currency);
  const isPriceChanged = unitAmount !== (meter?.unitAmount ?? null);
  const save = useMutation({
    gcTime: 0,
    mutationFn: () => {
      const terms = {
        labels: textOf(draft.labels),
        unitLabels: textOf(draft.unitLabels),
        includedDefault: optionalCount(draft.included),
        minQuantity: optionalCount(draft.min) ?? 0,
        maxQuantity: optionalCount(draft.max),
        adjustNextPeriod: draft.adjustNextPeriod,
        billFinalPeriod: draft.billFinalPeriod,
        holdOnDispute: draft.holdOnDispute,
        floorFromLimit: draft.floorFromLimit,
        ...(meter === null || isPriceChanged ? { unitAmount } : {}),
      };
      return meter
        ? api("PATCH", `/v1/meters/${meter.id}`, terms)
        : api("POST", "/v1/meters", { productId, key: draft.key, ...terms });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: METERS_KEY });
      onClose();
    },
  });
  const isValid =
    ![draft.included, draft.min, draft.max].some(isCountInvalid) &&
    (meter !== null || (KEY.test(draft.key) && !existingKeys.includes(draft.key))) &&
    (draft.price.trim() === "" || unitAmount !== null) &&
    (draft.max.trim() === "" || Number(draft.max) >= Number(draft.min || 0));
  const { t } = useLingui();
  return (
    <form
      className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <KeyField
        meter={meter}
        value={draft.key}
        suggestions={(seen.data?.keys ?? []).filter((item) => !existingKeys.includes(item))}
        error={save.error}
        onChange={(key) => patch({ key })}
      />
      <UnlimitedNotice productId={productId} draftKey={draft.key} />
      <LabelFields legend={t`Name`} values={draft.labels} onChange={(labels) => patch({ labels })} />
      <LabelFields legend={t`Unit`} values={draft.unitLabels} onChange={(unitLabels) => patch({ unitLabels })} />
      <QuantityFields
        draft={draft}
        currency={currency}
        isPriceChanged={isPriceChanged}
        error={save.error}
        onChange={patch}
      />
      <BillingOptions draft={draft} onChange={patch} />
      <MeteringStripeProblem error={save.error} />
      <FormError error={isStripeProblem(save.error) ? null : save.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" isLoading={save.isPending} disabled={!isValid}>
          {meter ? <Trans>Save meter</Trans> : <Trans>Create meter</Trans>}
        </Button>
      </div>
    </form>
  );
}

function isStripeProblem(error: unknown): boolean {
  return error instanceof ApiError && error.code === "metering_requires_stripe";
}

export function MeterDialog({
  productId,
  currency,
  meter,
  open,
  existingKeys,
  onClose,
}: {
  productId: string;
  currency: string;
  meter: Meter | null;
  open: boolean;
  existingKeys: readonly string[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={meter ? t`Edit meter` : t`New meter`}
      description={t`A meter counts one of the counters your app reports. With a price it also charges for the units above what the plan includes.`}
    >
      {open && (
        <MeterForm
          key={meter?.id ?? "new"}
          productId={productId}
          currency={currency}
          meter={meter}
          existingKeys={existingKeys}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

export function ArchiveMeterDialog({ meter, onClose }: { meter: Meter | null; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [isForced, setIsForced] = useState(false);
  const archive = useMutation({
    gcTime: 0,
    mutationFn: () => api("POST", `/v1/meters/${meter?.id}/archive${isForced ? "?force=true" : ""}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: METERS_KEY });
      close();
    },
  });
  const close = () => {
    setIsForced(false);
    archive.reset();
    onClose();
  };
  return (
    <ConfirmDialog
      open={meter !== null}
      onClose={close}
      title={t`Archive this meter?`}
      confirmLabel={t`Archive`}
      isPending={archive.isPending}
      error={archive.error}
      onConfirm={() => archive.mutate()}
      description={
        <span className="flex flex-col gap-3">
          <span>
            <Trans>
              The meter stops opening periods. Periods that are still open finish and are billed first, then the meter
              is archived. Nothing is deleted.
            </Trans>
          </span>
          <Checkbox
            label={t`Close the open periods now`}
            checked={isForced}
            onChange={(event) => setIsForced(event.target.checked)}
          />
        </span>
      }
    />
  );
}

export function priceText(amount: number | null, currency: string, locale: string): string {
  return amount === null ? "" : formatMoney(amount, currency, locale);
}
