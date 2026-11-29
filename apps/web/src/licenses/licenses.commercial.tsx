import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney, toDecimalString } from "@marquekey/platform/money";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { MoneyField } from "../infra/amount-fields.tsx";
import { isAmountInvalid, optionalAmount } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useCan, useOwnsRecord } from "../infra/can.ts";
import { useAllItems } from "../infra/paged.ts";
import { supportLevelsQuery } from "../pricing/pricing.queries.ts";
import type { Interval } from "../sales/sales.queries.ts";

const INTERVALS: Interval[] = ["P1M", "P3M", "P6M", "P1Y"];

interface Commercial {
  licenseId: string;
  channel: "sales" | "store" | "trial" | "provider";
  supportLevel: string;
  priceAmount: number | null;
  currency: string;
  interval: Interval | null;
  supportAmount: number;
  addons: { limit: Record<string, number>; instances?: number };
  storePlanId: string | null;
}

const commercialKey = (licenseId: string) => ["licenses", "commercial", licenseId] as const;

function CommercialForm({
  productId,
  resellerId,
  commercial,
}: {
  productId: string;
  resellerId: string | null;
  commercial: Commercial;
}) {
  const { t } = useLingui();
  const isOwned = useOwnsRecord(resellerId);
  const canManage = useCan("licenses:manage", "write", "mode", productId) && isOwned;
  const queryClient = useQueryClient();
  const ids = { support: useId(), price: useId(), currency: useId(), interval: useId(), supportAmount: useId() };
  const levels = useAllItems(supportLevelsQuery(productId)).items.filter((level) => !level.archivedAt);
  const [supportLevel, setSupportLevel] = useState(commercial.supportLevel);
  const [price, setPrice] = useState(toDecimalString(commercial.priceAmount, commercial.currency));
  const [currency, setCurrency] = useState(commercial.currency);
  const [interval, setInterval] = useState<Interval | "">(commercial.interval ?? "");
  const [supportAmount, setSupportAmount] = useState(toDecimalString(commercial.supportAmount, commercial.currency));
  const intervalLabels: Record<Interval, string> = {
    P1M: t`1 month`,
    P3M: t`3 months`,
    P6M: t`6 months`,
    P1Y: t`1 year`,
  };
  const isInvalid = isAmountInvalid(price, currency) || isAmountInvalid(supportAmount, currency);
  const save = useMutation({
    mutationFn: () =>
      api<Commercial>("PUT", `/v1/licenses/${commercial.licenseId}/commercial`, {
        supportLevel,
        priceAmount: optionalAmount(price, currency),
        currency: currency.trim().toLowerCase(),
        interval: interval === "" ? null : interval,
        supportAmount: optionalAmount(supportAmount, currency) ?? 0,
        addons: { limit: commercial.addons.limit },
      }),
    onSuccess: (next) => queryClient.setQueryData(commercialKey(commercial.licenseId), next),
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t`Support level`} htmlFor={ids.support} error={fieldMessageOf(save.error, "supportLevel")}>
          <Select
            id={ids.support}
            disabled={!canManage}
            value={supportLevel}
            onChange={(event) => setSupportLevel(event.target.value)}
          >
            {!levels.some((level) => level.slug === supportLevel) && (
              <option value={supportLevel}>{supportLevel}</option>
            )}
            {levels.map((level) => (
              <option key={level.id} value={level.slug}>
                {level.labels.en ?? level.slug}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t`Billing period`} htmlFor={ids.interval} error={fieldMessageOf(save.error, "interval")}>
          <Select
            id={ids.interval}
            disabled={!canManage}
            value={interval}
            onChange={(event) => setInterval(event.target.value as Interval | "")}
          >
            <option value="">{t`Not recurring`}</option>
            {INTERVALS.map((key) => (
              <option key={key} value={key}>
                {intervalLabels[key]}
              </option>
            ))}
          </Select>
        </Field>
        <MoneyField
          id={ids.price}
          label={t`Price`}
          hint={t`What the customer pays each time. Empty means no price.`}
          currency={currency}
          disabled={!canManage}
          value={price}
          onChange={setPrice}
        />
        <Field label={t`Currency`} htmlFor={ids.currency} error={fieldMessageOf(save.error, "currency")}>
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
          id={ids.supportAmount}
          label={t`Support price`}
          currency={currency}
          disabled={!canManage}
          value={supportAmount}
          onChange={setSupportAmount}
        />
      </div>
      <FormError error={save.error} />
      {canManage && (
        <Button type="submit" className="self-end" isLoading={save.isPending} disabled={isInvalid}>
          <Trans>Save commercial terms</Trans>
        </Button>
      )}
    </form>
  );
}

export function LicenseCommercial({
  licenseId,
  productId,
  resellerId,
}: {
  licenseId: string;
  productId: string;
  resellerId: string | null;
}) {
  const { t, i18n } = useLingui();
  const commercial = useQuery({
    queryKey: commercialKey(licenseId),
    queryFn: () => api<Commercial>("GET", `/v1/licenses/${licenseId}/commercial`),
  });
  const channels: Record<Commercial["channel"], string> = {
    store: t`Store`,
    sales: t`Sales`,
    trial: t`Trial`,
    provider: t`Provider`,
  };
  if (!commercial.data) {
    return <LoadingOrError error={commercial.error} />;
  }
  const data = commercial.data;
  const extras = Object.entries(data.addons.limit);
  return (
    <ListCard
      title={t`Commercial terms`}
      description={t`What was sold with this license. These terms feed renewals, reports and the portal.`}
      action={<Badge tone="outline">{channels[data.channel]}</Badge>}
    >
      <CommercialForm
        key={`${data.licenseId}-${data.priceAmount}-${data.supportLevel}-${data.interval}`}
        productId={productId}
        resellerId={resellerId}
        commercial={data}
      />
      <div>
        <h3 className="mb-2 font-medium text-sm">
          <Trans>Add-ons</Trans>
        </h3>
        {extras.length === 0 && data.addons.instances === undefined ? (
          <p className="text-muted-foreground text-sm">
            <Trans>No add-ons.</Trans>
          </p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {data.addons.instances !== undefined && (
              <li>
                <Badge tone="neutral">{t`${data.addons.instances} extra instances`}</Badge>
              </li>
            )}
            {extras.map(([code, units]) => (
              <li key={code}>
                <Badge tone="neutral">{t`${code}: +${units}`}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
      {data.priceAmount !== null && (
        <p className="text-muted-foreground text-xs">
          <Trans>Recorded price: {formatMoney(data.priceAmount, data.currency, i18n.locale)}</Trans>
        </p>
      )}
    </ListCard>
  );
}
