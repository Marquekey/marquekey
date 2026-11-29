import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, hasCode } from "../infra/api.ts";
import { INTERVAL_LABELS } from "../infra/intervals.ts";
import { formatMoney } from "../infra/money.ts";
import type { ChangeOptions, ChangePreview, Interval, PortalLicenseDetail } from "../infra/types.ts";

interface Draft {
  instances: string;
  interval: Interval | null;
  supportLevel: string;
}

function Preview({ preview }: { preview: ChangePreview }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-muted px-4 py-3 text-sm">
      {preview.direction === "up" ? (
        <p className="font-medium">
          <Trans>Due now: {formatMoney(preview.amountDueNow, preview.currency)}</Trans>
        </p>
      ) : (
        <p className="font-medium">
          <Trans>Applies on {formatDate(preview.effectiveAt)}. Nothing to pay now.</Trans>
        </p>
      )}
      <p className="text-muted-foreground">
        <Trans>
          Then {formatMoney(preview.newIntervalAmount, preview.currency)} on {formatDate(preview.nextRenewalAt)}.
        </Trans>
      </p>
    </div>
  );
}

export function SubscriptionChangeForm({ license, options }: { license: PortalLicenseDetail; options: ChangeOptions }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>({
    instances: String(license.maxActivations),
    interval: license.interval,
    supportLevel: license.supportLevel,
  });
  const instances = Number.parseInt(draft.instances, 10);
  const body = {
    ...(Number.isNaN(instances) || instances === license.maxActivations ? {} : { instances }),
    ...(draft.interval === null || draft.interval === license.interval ? {} : { interval: draft.interval }),
    ...(draft.supportLevel === license.supportLevel ? {} : { supportLevel: draft.supportLevel }),
  };
  const isChanged = Object.keys(body).length > 0;
  const edit = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    preview.reset();
    apply.reset();
  };
  const preview = useMutation({
    mutationFn: () => api<ChangePreview>("POST", `/v1/portal/licenses/${license.id}/subscription/preview`, body),
  });
  const apply = useMutation({
    mutationFn: () => api("POST", `/v1/portal/licenses/${license.id}/subscription/change`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["license", license.id] }),
  });
  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-5"
      onSubmit={(event) => {
        event.preventDefault();
        preview.mutate();
      }}
    >
      <h2 className="font-semibold">
        <Trans>Change your subscription</Trans>
      </h2>
      <Field label={t`Instances`} htmlFor="instances" error={fieldMessageOf(preview.error ?? apply.error, "instances")}>
        <Input
          id="instances"
          type="number"
          inputMode="numeric"
          min={1}
          max={options.instancesMax}
          required
          value={draft.instances}
          onChange={(event) => edit({ instances: event.target.value })}
        />
      </Field>
      {license.interval !== null && (
        <Field
          label={t`Billing period`}
          htmlFor="interval"
          error={fieldMessageOf(preview.error ?? apply.error, "interval")}
        >
          <Select
            id="interval"
            value={draft.interval ?? ""}
            onChange={(event) => edit({ interval: event.target.value as Interval })}
          >
            {options.intervals.map((entry) => (
              <option key={entry.interval} value={entry.interval}>
                {i18n._(INTERVAL_LABELS[entry.interval])}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {options.supportLevels.length > 0 && (
        <Field
          label={t`Support`}
          htmlFor="support"
          error={fieldMessageOf(preview.error ?? apply.error, "supportLevel")}
        >
          <Select
            id="support"
            value={draft.supportLevel}
            onChange={(event) => edit({ supportLevel: event.target.value })}
          >
            {options.supportLevels.map((level) => (
              <option key={level.slug} value={level.slug}>
                {level.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {preview.data && !apply.isSuccess && <Preview preview={preview.data} />}
      {apply.isSuccess && (
        <Notice>
          <Trans>Done. The change is saved and your license will reflect it shortly.</Trans>
        </Notice>
      )}
      {hasCode(apply.error, "payment_failed") ? (
        <FormError error={new Error(t`The payment failed and nothing changed. Check your card in Manage billing.`)} />
      ) : (
        <FormError error={preview.error ?? apply.error} />
      )}
      {!apply.isSuccess && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant={preview.data ? "outline" : "default"}
            disabled={!isChanged}
            isLoading={preview.isPending}
          >
            <Trans>Preview the change</Trans>
          </Button>
          {preview.data && (
            <Button type="button" isLoading={apply.isPending} onClick={() => apply.mutate()}>
              <Trans>Confirm change</Trans>
            </Button>
          )}
        </div>
      )}
    </form>
  );
}
