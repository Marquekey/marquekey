import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney, toDecimalString } from "@marquekey/platform/money";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Checkbox, Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { MoneyField } from "../infra/amount-fields.tsx";
import { isAmountInvalid, optionalAmount } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { type Interval, type PricingModel, STORE_SETTINGS_KEY, type StoreSettings } from "../sales/sales.queries.ts";

const MODELS: PricingModel[] = ["plans", "calculator"];

export function BillingTab({ settings }: { settings: StoreSettings }) {
  const { t, i18n } = useLingui();
  const canManage = useCan("store:manage");
  const ids = { currency: useId(), all: useId(), discount: useId() };
  const queryClient = useQueryClient();
  const [models, setModels] = useState<PricingModel[]>(settings.pricingModels);
  const [currency, setCurrency] = useState(settings.currency);
  const [allFeatures, setAllFeatures] = useState(toDecimalString(settings.allFeaturesMonthly, settings.currency));
  const [intervals, setIntervals] = useState(settings.intervals);
  const labels: Record<PricingModel, string> = {
    plans: t`Presets: fixed bundles of features`,
    calculator: t`Calculator: customers build their own plan`,
  };
  const intervalLabels: Record<Interval, string> = {
    P1M: t`1 month`,
    P3M: t`3 months`,
    P6M: t`6 months`,
    P1Y: t`1 year`,
  };
  const save = useMutation({
    mutationFn: () =>
      api<StoreSettings>("PATCH", `/v1/store-settings/${settings.productId}`, {
        pricingModels: models,
        currency: currency.trim().toLowerCase(),
        intervals,
        allFeaturesMonthly: optionalAmount(allFeatures, currency),
      }),
    onSuccess: (next) => queryClient.setQueryData([...STORE_SETTINGS_KEY, settings.productId], next),
  });
  return (
    <ListCard
      title={t`Models, currency and periods`}
      description={t`How the store prices this product. The currency cannot change while prices or subscriptions use it.`}
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <fieldset className="flex flex-col gap-1" disabled={!canManage}>
          <legend className="mb-1 font-medium text-sm">
            <Trans>Pricing models</Trans>
          </legend>
          {MODELS.map((model) => (
            <Checkbox
              key={model}
              label={labels[model]}
              checked={models.includes(model)}
              onChange={(event) =>
                setModels(event.target.checked ? [...models, model] : models.filter((item) => item !== model))
              }
            />
          ))}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={t`Currency`}
            htmlFor={ids.currency}
            error={fieldMessageOf(save.error, "currency")}
            hint={t`Three-letter code, for example usd.`}
          >
            <Input
              id={ids.currency}
              required
              maxLength={3}
              pattern="[A-Za-z]{3}"
              autoComplete="off"
              spellCheck={false}
              disabled={!canManage}
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
            />
          </Field>
          <MoneyField
            id={ids.all}
            label={t`All features, per month`}
            hint={
              settings.allFeaturesMonthly === null
                ? t`Empty means the calculator has no all-features price.`
                : t`Currently ${formatMoney(settings.allFeaturesMonthly, settings.currency, i18n.locale)}.`
            }
            currency={currency}
            disabled={!canManage}
            value={allFeatures}
            onChange={setAllFeatures}
          />
        </div>
        <fieldset className="flex flex-col gap-2" disabled={!canManage}>
          <legend className="mb-1 font-medium text-sm">
            <Trans>Billing periods</Trans>
          </legend>
          {intervals.map((entry, index) => (
            <div key={entry.interval} className="flex flex-wrap items-end gap-4">
              <Checkbox
                className="min-w-32"
                label={intervalLabels[entry.interval]}
                checked={entry.enabled}
                onChange={(event) =>
                  setIntervals(
                    intervals.map((item, at) => (at === index ? { ...item, enabled: event.target.checked } : item)),
                  )
                }
              />
              <Field
                label={t`Discount %`}
                htmlFor={`${ids.discount}-${entry.interval}`}
                error={fieldMessageOf(save.error, `intervals.${index}.discountPercent`)}
              >
                <Input
                  id={`${ids.discount}-${entry.interval}`}
                  className="w-24"
                  inputMode="numeric"
                  autoComplete="off"
                  value={String(entry.discountPercent)}
                  onChange={(event) =>
                    setIntervals(
                      intervals.map((item, at) =>
                        at === index ? { ...item, discountPercent: Number(event.target.value) || 0 } : item,
                      ),
                    )
                  }
                />
              </Field>
            </div>
          ))}
        </fieldset>
        <FormError error={save.error} />
        {canManage && (
          <Button
            type="submit"
            className="self-end"
            isLoading={save.isPending}
            disabled={isAmountInvalid(allFeatures, currency)}
          >
            <Trans>Save</Trans>
          </Button>
        )}
      </form>
    </ListCard>
  );
}
