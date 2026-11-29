import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney, parseMoney, toDecimalString } from "@marquekey/platform/money";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Table, TableHead, TableRow, Td, Th } from "@marquekey/ui/table.tsx";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useReauth } from "../infra/reauth.tsx";

interface BillingSettings {
  hasStripeKey: boolean;
  keyFingerprint: string | null;
  keyLast4: string | null;
  livemode: boolean | null;
  stripeAccountId: string | null;
  currency: string;
  webhook: {
    hasEndpoint: boolean;
    hasManualSigning: boolean;
    endpointUrl: string | null;
    lastEvent: { type: string; receivedAt: string } | null;
    lastError: { message: string; at: string } | null;
  };
  hasPortalConfiguration: boolean;
}

interface PlanPrice {
  planId: string;
  interval: "month" | "year";
  currency: string;
  amount: number;
  isActive: boolean;
}

interface PlanPrices {
  data: { planId: string; planName: string; kind: string; prices: PlanPrice[] }[];
}

const OPERATOR_BILLING_KEY = ["operator-billing"] as const;

const settingsQuery = queryOptions({
  queryKey: [...OPERATOR_BILLING_KEY, "settings"],
  queryFn: () => api<BillingSettings>("GET", "/v1/cloud/operator/billing"),
  retry: false,
});

const pricesQuery = queryOptions({
  queryKey: [...OPERATOR_BILLING_KEY, "prices"],
  queryFn: () => api<PlanPrices>("GET", "/v1/cloud/operator/billing/prices"),
  retry: false,
});

function StripeKeyForm({ settings }: { settings: BillingSettings }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const keyId = useId();
  const signingId = useId();
  const currencyId = useId();
  const [form, setForm] = useState({ key: "", signing: "", currency: settings.currency });
  const refresh = () => queryClient.invalidateQueries({ queryKey: OPERATOR_BILLING_KEY });
  const save = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api("PUT", "/v1/cloud/operator/billing", {
          stripeSecretKey: form.key.trim(),
          currency: form.currency.trim().toLowerCase(),
          ...(form.signing.trim() ? { manualWebhookSecret: form.signing.trim() } : {}),
        }),
      ),
    onSuccess: async () => {
      setForm((current) => ({ ...current, key: "", signing: "" }));
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => withReauth(() => api("DELETE", "/v1/cloud/operator/billing/stripe-key")),
    onSuccess: refresh,
  });
  return (
    <FormCard
      id="cloud-billing-stripe"
      label={t`Stripe account of Marquekey`}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
      actions={
        <>
          {settings.hasStripeKey && (
            <ConfirmButton
              variant="outline"
              disabled={remove.isPending}
              title={t`Remove the Stripe key?`}
              description={t`Vendors can't buy plans until a new key is saved. It is refused while a vendor has a live subscription.`}
              confirmLabel={t`Remove key`}
              onConfirm={() => remove.mutate()}
            >
              <Trans>Remove key</Trans>
            </ConfirmButton>
          )}
          <Button type="submit" disabled={save.isPending || form.key.trim() === ""}>
            <Trans>Save key</Trans>
          </Button>
        </>
      }
    >
      {settings.hasStripeKey ? (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          <dt className="text-muted-foreground">
            <Trans>Account</Trans>
          </dt>
          <dd className="flex flex-wrap items-center gap-2">
            <span translate="no">{settings.stripeAccountId}</span>
            <Badge tone={settings.livemode ? "success" : "warning"}>
              {settings.livemode ? t`Live mode` : t`Test mode`}
            </Badge>
          </dd>
          <dt className="text-muted-foreground">
            <Trans>Key</Trans>
          </dt>
          <dd translate="no">…{settings.keyLast4}</dd>
          <dt className="text-muted-foreground">
            <Trans>Webhook</Trans>
          </dt>
          <dd className="flex min-w-0 items-center gap-2">
            {settings.webhook.endpointUrl ? (
              <>
                <span className="truncate" translate="no">
                  {settings.webhook.endpointUrl}
                </span>
                <CopyButton value={settings.webhook.endpointUrl} label={t`Copy the webhook address`} />
              </>
            ) : (
              <Trans>Not created</Trans>
            )}
          </dd>
          <dt className="text-muted-foreground">
            <Trans>Last event</Trans>
          </dt>
          <dd>
            {settings.webhook.lastEvent
              ? `${settings.webhook.lastEvent.type}, ${formatDateTime(settings.webhook.lastEvent.receivedAt)}`
              : t`None yet`}
          </dd>
          {settings.webhook.lastError && (
            <>
              <dt className="text-muted-foreground">
                <Trans>Last error</Trans>
              </dt>
              <dd className="text-destructive">
                {settings.webhook.lastError.message} ({formatDateTime(settings.webhook.lastError.at)})
              </dd>
            </>
          )}
        </dl>
      ) : (
        <p className="text-muted-foreground text-sm">
          <Trans>Without a key vendors stay on their plan and can't buy another one.</Trans>
        </p>
      )}
      <Field
        label={settings.hasStripeKey ? t`New secret key` : t`Secret key`}
        htmlFor={keyId}
        error={fieldMessageOf(save.error ?? remove.error, "stripeSecretKey")}
        hint={t`A secret or restricted key of the Stripe account that charges the vendors. It is stored encrypted and never shown again.`}
      >
        <Input
          id={keyId}
          name="stripeSecretKey"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          placeholder="sk_live_..."
          value={form.key}
          onChange={(event) => setForm({ ...form, key: event.target.value })}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <Field
          label={t`Extra signing secret (optional)`}
          htmlFor={signingId}
          hint={t`Only when you also send events from a webhook endpoint you created by hand.`}
        >
          <Input
            id={signingId}
            name="manualWebhookSecret"
            type="password"
            autoComplete="off"
            spellCheck={false}
            maxLength={256}
            placeholder="whsec_..."
            value={form.signing}
            onChange={(event) => setForm({ ...form, signing: event.target.value })}
          />
        </Field>
        <Field label={t`Currency`} htmlFor={currencyId} error={fieldMessageOf(save.error ?? remove.error, "currency")}>
          <Input
            id={currencyId}
            name="currency"
            autoComplete="off"
            spellCheck={false}
            maxLength={3}
            pattern="[A-Za-z]{3}"
            value={form.currency}
            onChange={(event) => setForm({ ...form, currency: event.target.value })}
          />
        </Field>
      </div>
      <FormError error={save.error ?? remove.error} />
    </FormCard>
  );
}

function PriceForm({
  planId,
  planName,
  interval,
  currency,
  price,
}: {
  planId: string;
  planName: string;
  interval: PlanPrice["interval"];
  currency: string;
  price: PlanPrice | null;
}) {
  const { t, i18n } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const amountId = useId();
  const [amount, setAmount] = useState(toDecimalString(price?.amount ?? null, currency));
  const parsed = parseMoney(amount, currency);
  const save = useMutation({
    mutationFn: (value: number) =>
      withReauth(() =>
        api("PUT", `/v1/cloud/operator/plans/${planId}/price`, { interval, currency, amount: value, isActive: true }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: OPERATOR_BILLING_KEY }),
  });
  const label = interval === "month" ? t`${planName}, monthly` : t`${planName}, yearly`;
  return (
    <form
      aria-label={label}
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (parsed !== null) {
          save.mutate(parsed);
        }
      }}
    >
      <Field
        label={t`Amount`}
        htmlFor={amountId}
        error={fieldMessageOf(save.error, "amount")}
        hint={price ? formatMoney(price.amount, price.currency, i18n.locale) : t`Not sold`}
      >
        <Input
          id={amountId}
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          className="w-28 tabular-nums"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
      </Field>
      <Button type="submit" size="sm" variant="outline" disabled={save.isPending || parsed === null}>
        <Trans>Save</Trans>
      </Button>
      <FormError error={save.error} />
    </form>
  );
}

function PricesTable({ currency }: { currency: string }) {
  const { t } = useLingui();
  const prices = useQuery(pricesQuery);
  if (!prices.data) {
    return <LoadingOrError error={prices.error} />;
  }
  return (
    <Table label={t`Prices of the plans`}>
      <TableHead>
        <tr>
          <Th>
            <Trans>Plan</Trans>
          </Th>
          <Th>
            <Trans>Monthly</Trans>
          </Th>
          <Th>
            <Trans>Yearly</Trans>
          </Th>
        </tr>
      </TableHead>
      <tbody>
        {prices.data.data.map((plan) => (
          <TableRow key={plan.planId}>
            <Td>
              <span translate="no">{plan.planName}</span>
            </Td>
            {(["month", "year"] as const).map((interval) => (
              <Td key={interval}>
                <PriceForm
                  planId={plan.planId}
                  planName={plan.planName}
                  interval={interval}
                  currency={currency}
                  price={
                    plan.prices.find(
                      (candidate) => candidate.interval === interval && candidate.currency === currency,
                    ) ?? null
                  }
                />
              </Td>
            ))}
          </TableRow>
        ))}
      </tbody>
    </Table>
  );
}

export function CloudBillingSection() {
  const { t } = useLingui();
  const settings = useQuery(settingsQuery);
  return (
    <FormSection
      title={t`Billing of the vendors`}
      description={t`The Stripe account of Marquekey that charges the vendors for their plan. The Stripe accounts of the vendors, which charge their customers, are set up by each vendor.`}
    >
      {settings.data ? <StripeKeyForm settings={settings.data} /> : <LoadingOrError error={settings.error} />}
      {settings.data && <PricesTable currency={settings.data.currency} />}
    </FormSection>
  );
}
