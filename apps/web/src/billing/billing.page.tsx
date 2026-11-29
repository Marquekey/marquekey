import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney } from "@marquekey/platform/money";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ChoiceCard } from "@marquekey/ui/choice-card.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate, formatNumber } from "@marquekey/ui/format.ts";
import { Meter } from "@marquekey/ui/meter.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Receipt } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { goTo } from "../infra/go-to.ts";
import { LiveWrites } from "../infra/live-writes.tsx";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { cloudVendorsQuery } from "../shell/vendor-switcher.queries.ts";
import {
  BILLING_KEY,
  billingQuery,
  changeEffectOf,
  type Interval,
  type PurchasablePlan,
  type VendorBilling,
} from "./billing.queries.ts";

export const route = "/billing";

export const permission: Permission = "billing:read";

export const nav: NavEntry = { section: "organization", label: msg`Billing`, icon: Receipt, isCloudOnly: true };

const DEV_PLAN_KEY = "dev";

const INTERVALS: readonly Interval[] = ["month", "year"];

function percentOf(used: number, limit: number) {
  if (limit <= 0) {
    return used > 0 ? 100 : 0;
  }
  return Math.round((used * 100) / limit);
}

function UsageRow({ label, used, limit }: { label: string; used: number; limit: number }) {
  const { t } = useLingui();
  const percent = percentOf(used, limit);
  const usedText = formatNumber(used);
  const limitText = formatNumber(limit);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">
          <Trans>
            {usedText} of {limitText}
          </Trans>
        </span>
      </div>
      <Meter value={percent} label={t`${label}: ${percent}% of the plan`} />
    </div>
  );
}

function CurrentPlan({ billing }: { billing: VendorBilling }) {
  const { t } = useLingui();
  const subscription = billing.subscription;
  const periodEnd = subscription?.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd) : null;
  const limits = billing.limits;
  return (
    <section
      aria-label={t`Current plan`}
      className="flex flex-col gap-6 rounded-xl border bg-card p-5 shadow-[0_1px_0_rgb(0_0_0/0.03)] sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-muted-foreground text-sm">
            <Trans>Current plan</Trans>
          </p>
          <p className="font-semibold text-2xl tracking-[-0.02em]" translate="no">
            {billing.plan?.name ?? t`No plan`}
          </p>
          {periodEnd && !subscription?.cancelAtPeriodEnd && (
            <p className="text-muted-foreground text-sm">
              <Trans>Renews on {periodEnd}</Trans>
            </p>
          )}
          {periodEnd && subscription?.cancelAtPeriodEnd && (
            <p className="text-muted-foreground text-sm">
              <Trans>Moves to Dev on {periodEnd}</Trans>
            </p>
          )}
        </div>
        {subscription?.status === "past_due" && (
          <Badge tone="destructive" hasGlyph>
            <Trans>Payment failed</Trans>
          </Badge>
        )}
        {billing.plan?.isManagedByOperator && (
          <Badge hasGlyph>
            <Trans>Managed by the operator</Trans>
          </Badge>
        )}
      </div>
      {limits && (
        <div className="grid gap-4 sm:grid-cols-2">
          <UsageRow
            label={t`Active licenses in live`}
            used={billing.usage.activeLicenses}
            limit={limits.activeLicenses}
          />
          <UsageRow label={t`Products`} used={billing.usage.products} limit={limits.products} />
          <UsageRow label={t`Users`} used={billing.usage.users} limit={limits.users} />
          <UsageRow label={t`Custom domains`} used={billing.usage.domains} limit={limits.domains} />
        </div>
      )}
    </section>
  );
}

function Notices({ billing }: { billing: VendorBilling }) {
  const subscription = billing.subscription;
  const pastDue = subscription?.pastDueSince ? formatDate(subscription.pastDueSince) : null;
  const overSince = billing.overLimitSince ? formatDate(billing.overLimitSince) : null;
  const error = subscription?.lastPaymentError;
  const readOnlyOn = billing.readOnlyAt ? formatDate(billing.readOnlyAt) : null;
  const graceEnd = billing.overLimitGraceEndsAt ? formatDate(billing.overLimitGraceEndsAt) : null;
  const isStopped = billing.status === "read_only" || billing.status === "restricted";
  return (
    <>
      {isStopped && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="font-medium">
            {billing.status === "restricted" ? (
              <Trans>Your vendor is restricted</Trans>
            ) : (
              <Trans>Your vendor is read-only</Trans>
            )}
          </p>
          <p className="text-muted-foreground">
            <Trans>Pay the invoice to go back to normal. Your licenses and instances keep working meanwhile.</Trans>
          </p>
        </div>
      )}
      {pastDue && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="font-medium">
            <Trans>The payment of {pastDue} failed</Trans>
          </p>
          <p className="text-muted-foreground">
            {error ? (
              <Trans>
                Stripe said: {error}. Update the card in Payment method and invoices; your licenses and instances keep
                working.
              </Trans>
            ) : (
              <Trans>Update the card in Payment method and invoices; your licenses and instances keep working.</Trans>
            )}
          </p>
          {readOnlyOn && !isStopped && (
            <p className="text-muted-foreground">
              <Trans>If it stays unpaid, the vendor turns read-only on {readOnlyOn}.</Trans>
            </p>
          )}
        </div>
      )}
      {overSince && (
        <div role="status" className="rounded-lg border border-warning/50 bg-warning/5 p-4 text-sm">
          <p className="font-medium">
            <Trans>Over the active licenses of the plan since {overSince}</Trans>
          </p>
          <p className="text-muted-foreground">
            <Trans>
              Everything that exists keeps working. After the grace period new live licenses stop until you move to a
              larger plan.
            </Trans>
          </p>
          {graceEnd && (
            <p className="text-muted-foreground">
              <Trans>The grace period ends on {graceEnd}.</Trans>
            </p>
          )}
        </div>
      )}
    </>
  );
}

function PlanCard({
  plan,
  interval,
  currency,
  isCurrent,
  isSelected,
  onSelect,
}: {
  plan: PurchasablePlan;
  interval: Interval;
  currency: string;
  isCurrent: boolean;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const { t, i18n } = useLingui();
  const price = plan.prices.find((candidate) => candidate.interval === interval);
  const isFree = plan.planKey === DEV_PLAN_KEY;
  const amount = price ? formatMoney(price.amount, currency, i18n.locale) : null;
  const licenses = formatNumber(plan.limits.activeLicenses);
  const products = formatNumber(plan.limits.products);
  const users = formatNumber(plan.limits.users);
  let priceText = t`Not sold yearly`;
  if (isFree) {
    priceText = t`Free`;
  } else if (amount && interval === "month") {
    priceText = t`${amount} a month`;
  } else if (amount) {
    priceText = t`${amount} a year`;
  }
  return (
    <ChoiceCard
      selected={isSelected}
      onSelect={onSelect}
      disabled={isCurrent || (!isFree && !price)}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span translate="no">{plan.name}</span>
          {isCurrent && (
            <Badge tone="success">
              <Trans>Current</Trans>
            </Badge>
          )}
        </span>
      }
      description={
        <span className="flex flex-col gap-1">
          <span className="font-medium text-foreground text-sm tabular-nums">{priceText}</span>
          <span>
            <Trans>
              {licenses} active licenses, {products} products, {users} users
            </Trans>
          </span>
        </span>
      }
    />
  );
}

function PlanChooser({ billing }: { billing: VendorBilling }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [interval, setInterval] = useState<Interval>("month");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const hasYearly = billing.plans.some((plan) => plan.prices.some((price) => price.interval === "year"));
  const selected = billing.plans.find((plan) => plan.id === selectedId) ?? null;
  const subscription = billing.subscription;
  const refresh = (data: VendorBilling) => queryClient.setQueryData(BILLING_KEY, data);
  const checkout = useMutation({
    mutationFn: (planId: string) =>
      withReauth(() => api<{ url: string }>("POST", "/v1/cloud/billing/checkout", { planId, interval })),
    onSuccess: ({ url }) => goTo(url),
  });
  const change = useMutation({
    mutationFn: (planId: string) =>
      withReauth(() => api<VendorBilling>("PUT", "/v1/cloud/billing/subscription", { planId, interval })),
    onSuccess: (data) => {
      setSelectedId(null);
      refresh(data);
    },
  });
  const cancel = useMutation({
    mutationFn: () => withReauth(() => api<VendorBilling>("POST", "/v1/cloud/billing/cancel")),
    onSuccess: (data) => {
      setSelectedId(null);
      refresh(data);
      void queryClient.invalidateQueries({ queryKey: cloudVendorsQuery.queryKey });
    },
  });
  if (billing.plan?.isManagedByOperator) {
    return (
      <p className="text-muted-foreground text-sm">
        <Trans>Your plan is set by the operator of Marquekey. Contact them to change it.</Trans>
      </p>
    );
  }
  const isFree = selected?.planKey === DEV_PLAN_KEY;
  const selectedName = selected?.name ?? "";
  const periodEnd = subscription?.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd) : "";
  const changeEffectText = {
    charge: t`You will be charged the difference for the rest of this period now.`,
    credit: t`The unused time becomes a credit on your next invoice.`,
    restart: t`The billing period starts again today: the new price is invoiced now, minus the unused time of this period.`,
    same: undefined,
  };
  return (
    <FormSection
      title={t`Change plan`}
      description={t`A larger plan is charged at once for the rest of the period; a smaller one leaves credit for the next invoice. Switching between monthly and yearly starts a new period today and is invoiced now.`}
    >
      {hasYearly && (
        <fieldset className="flex gap-2">
          <legend className="sr-only">{t`Billing period`}</legend>
          {INTERVALS.map((value) => (
            <Button
              key={value}
              size="sm"
              variant={interval === value ? "default" : "outline"}
              aria-pressed={interval === value}
              onClick={() => setInterval(value)}
            >
              {value === "month" ? t`Monthly` : t`Yearly`}
            </Button>
          ))}
        </fieldset>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {billing.plans.map((plan) => (
          <PlanCard
            key={plan.id}
            plan={plan}
            interval={interval}
            currency={billing.currency}
            isCurrent={plan.id === billing.plan?.id}
            isSelected={plan.id === selectedId}
            onSelect={() => setSelectedId(plan.id)}
          />
        ))}
      </div>
      <FormError error={checkout.error ?? change.error ?? cancel.error} />
      {selected && !isFree && (
        <div className="flex justify-end">
          {subscription ? (
            <ConfirmButton
              disabled={change.isPending}
              title={t`Move to ${selectedName}?`}
              description={changeEffectText[changeEffectOf(subscription.price, selected, interval)]}
              confirmLabel={t`Change plan`}
              confirmVariant="default"
              onConfirm={() => change.mutate(selected.id)}
            >
              <Trans>Move to {selectedName}</Trans>
            </ConfirmButton>
          ) : (
            <Button disabled={checkout.isPending || !billing.hasBilling} onClick={() => checkout.mutate(selected.id)}>
              <Trans>Continue to payment</Trans>
            </Button>
          )}
        </div>
      )}
      {selected && isFree && subscription && (
        <div className="flex justify-end">
          <ConfirmButton
            variant="outline"
            disabled={cancel.isPending}
            title={t`Go back to Dev?`}
            description={t`Your plan stays until ${periodEnd} and then moves to Dev. Nothing is deleted; above the limits of Dev only new items stop.`}
            confirmLabel={t`Go back to Dev`}
            onConfirm={() => cancel.mutate()}
          >
            <Trans>Go back to Dev</Trans>
          </ConfirmButton>
        </div>
      )}
    </FormSection>
  );
}

function SubscriptionActions({ billing }: { billing: VendorBilling }) {
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const portal = useMutation({
    mutationFn: () => withReauth(() => api<{ url: string }>("POST", "/v1/cloud/billing/portal")),
    onSuccess: ({ url }) => goTo(url),
  });
  const resume = useMutation({
    mutationFn: () => withReauth(() => api<VendorBilling>("POST", "/v1/cloud/billing/resume")),
    onSuccess: (data) => {
      queryClient.setQueryData(BILLING_KEY, data);
      void queryClient.invalidateQueries({ queryKey: cloudVendorsQuery.queryKey });
    },
  });
  if (!billing.hasCustomer) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={portal.isPending} onClick={() => portal.mutate()}>
          <Trans>Payment method and invoices</Trans>
        </Button>
        {billing.subscription?.cancelAtPeriodEnd && (
          <Button disabled={resume.isPending} onClick={() => resume.mutate()}>
            <Trans>Keep current plan</Trans>
          </Button>
        )}
      </div>
      <FormError error={portal.error ?? resume.error} />
    </div>
  );
}

function CheckoutResult() {
  const result = new URLSearchParams(window.location.search).get("checkout");
  if (result === "success") {
    return (
      <p role="status" className="rounded-lg border bg-muted/40 p-4 text-sm">
        <Trans>Payment received. Your new plan shows here as soon as Stripe confirms it.</Trans>
      </p>
    );
  }
  if (result === "cancelled") {
    return (
      <p role="status" className="rounded-lg border bg-muted/40 p-4 text-sm">
        <Trans>The payment was cancelled; your plan did not change.</Trans>
      </p>
    );
  }
  return null;
}

export function Page() {
  const { t } = useLingui();
  const billing = useQuery(billingQuery);
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <title>{t`Billing`}</title>
      <PageHeader
        icon={Receipt}
        title={t`Billing`}
        description={t`Your Marquekey plan is charged by active licenses in live. Test mode is free and has no limit.`}
        actions={
          billing.data && (
            <LiveWrites>
              <SubscriptionActions billing={billing.data} />
            </LiveWrites>
          )
        }
      />
      {billing.data ? (
        <>
          <CheckoutResult />
          {!billing.data.hasBilling && (
            <p className="text-muted-foreground text-sm">
              <Trans>Paid plans are not available yet on this instance. Your current plan keeps working.</Trans>
            </p>
          )}
          <Notices billing={billing.data} />
          <CurrentPlan billing={billing.data} />
          <LiveWrites>
            <PlanChooser billing={billing.data} />
          </LiveWrites>
        </>
      ) : (
        <LoadingOrError error={billing.error} />
      )}
    </div>
  );
}
