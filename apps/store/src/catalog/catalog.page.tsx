import { i18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { formatNumber } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Check, SlidersHorizontal, Store } from "lucide-react";
import { useState } from "react";
import { BILLING_LABELS } from "../infra/intervals.ts";
import { formatMoney } from "../infra/money.ts";
import { catalogQuery } from "../infra/queries.ts";
import { useSiteText } from "../infra/texts.ts";
import type { Billing, CatalogPlan, Interval, StoreCatalog } from "../infra/types.ts";
import { ContactSalesLink, Unavailable } from "../infra/unavailable.tsx";
import { ProviderBuy, providerOptionFor } from "./catalog.provider.tsx";

export const route = "/$slug";

function PlanPrice({
  plan,
  price,
  currency,
  period,
}: {
  plan: CatalogPlan;
  price: number | null;
  currency: string;
  period: { months: number; discountPercent: number };
}) {
  const { t } = useLingui();
  if (plan.contactSalesOnly || (price === null && plan.perpetualAmount === null)) {
    return (
      <p className="font-medium text-lg">
        <Trans>Custom pricing</Trans>
      </p>
    );
  }
  if (price === null) {
    return (
      <p className="font-semibold text-3xl tabular-nums tracking-[-0.03em]">
        {formatMoney(plan.perpetualAmount ?? 0, currency)}
        <span className="ml-1.5 font-normal text-muted-foreground text-sm tracking-normal">
          <Trans>one-time</Trans>
        </span>
      </p>
    );
  }
  const monthly = plan.prices.P1M ?? null;
  const total = formatMoney(price * period.months, currency);
  const isResale = plan.kind === "reseller";
  let billed = isResale
    ? t`Billed every ${period.months} months: ${total}`
    : t`Billed every ${period.months} months: ${total} per instance`;
  if (period.months === 1) {
    billed = isResale ? t`Billed monthly: ${total}` : t`Billed monthly: ${total} per instance`;
  } else if (period.months === 12) {
    billed = isResale ? t`Billed yearly: ${total}` : t`Billed yearly: ${total} per instance`;
  }
  const discounted = monthly !== null && price < monthly;
  return (
    <>
      <p className="flex flex-wrap items-baseline gap-x-2 font-semibold text-3xl tabular-nums tracking-[-0.03em]">
        {discounted && (
          <s className="font-normal text-lg text-muted-foreground tracking-normal">{formatMoney(monthly, currency)}</s>
        )}
        <span>{formatMoney(price, currency)}</span>
        <span className="ml-1.5 font-normal text-muted-foreground text-sm tracking-normal">
          {isResale ? <Trans>per month</Trans> : <Trans>per instance, per month</Trans>}
        </span>
        {discounted && period.discountPercent > 0 && <Badge tone="success">{t`Save ${period.discountPercent}%`}</Badge>}
      </p>
      <p className="mt-1 text-muted-foreground text-sm">{billed}</p>
      {plan.perpetualAmount !== null && (
        <p className="mt-1 text-muted-foreground text-sm">
          <Trans>or {formatMoney(plan.perpetualAmount, currency)} once</Trans>
        </p>
      )}
    </>
  );
}

function PlanAction({
  catalog,
  plan,
  billing,
  canBuy,
}: {
  catalog: StoreCatalog;
  plan: CatalogPlan;
  billing: Billing;
  canBuy: boolean;
}) {
  const { t } = useLingui();
  if (canBuy) {
    return (
      <Link
        to="/$slug/buy"
        params={{ slug: catalog.product.slug }}
        search={{ plan: plan.slug, interval: billing }}
        className={buttonVariants({ size: "lg" })}
        aria-label={plan.kind === "reseller" ? t`Become a reseller: ${plan.name}` : t`Choose plan: ${plan.name}`}
      >
        {plan.kind === "reseller" ? <Trans>Become a reseller</Trans> : <Trans>Choose plan</Trans>}
      </Link>
    );
  }
  const option = catalog.checkoutEnabled || plan.contactSalesOnly ? null : providerOptionFor(plan, billing);
  if (option) {
    return <ProviderBuy catalog={catalog} plan={plan} option={option} />;
  }
  return <ContactSalesLink catalog={catalog} plan={plan.slug} variant="default" />;
}

function PlanCard({ plan, catalog, interval }: { plan: CatalogPlan; catalog: StoreCatalog; interval: Interval }) {
  const price = plan.prices[interval] ?? null;
  const period = catalog.intervals.find((entry) => entry.interval === interval) ?? {
    months: 1,
    discountPercent: 0,
  };
  const canBuy = catalog.checkoutEnabled && !plan.contactSalesOnly && (price !== null || plan.perpetualAmount !== null);
  const billing = price === null && plan.perpetualAmount !== null ? "perpetual" : interval;
  return (
    <li className="flex flex-col gap-5 rounded-xl border bg-card p-6 text-card-foreground">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold text-xl tracking-[-0.01em]">{plan.name}</h2>
        {plan.description && <p className="text-pretty text-muted-foreground text-sm">{plan.description}</p>}
      </div>
      <div className="min-h-20">
        <PlanPrice plan={plan} price={price} currency={catalog.currency} period={period} />
      </div>
      <ul className="flex flex-1 flex-col gap-2 text-sm">
        {plan.limits.map((limit) => (
          <li key={limit.code} className="flex gap-2">
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
            <span>
              {formatNumber(limit.value)} {limit.label}
            </span>
          </li>
        ))}
        {plan.features.map((feature) => (
          <li key={feature.code} className="flex gap-2">
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
            <span>{feature.label}</span>
          </li>
        ))}
      </ul>
      <PlanAction catalog={catalog} plan={plan} billing={billing} canBuy={canBuy} />
    </li>
  );
}

export function Page() {
  const { t } = useLingui();
  const { slug } = useParams({ strict: false }) as { slug: string };
  const catalog = useQuery(catalogQuery(slug));
  const headline = useSiteText("store.headline");
  const subtitle = useSiteText("store.subtitle");
  const [chosen, setChosen] = useState<Interval | null>(null);
  if (catalog.isError) {
    return <Unavailable error={catalog.error} />;
  }
  if (!catalog.data) {
    return <LoadingOrError error={null} />;
  }
  const data = catalog.data;
  const interval = chosen ?? data.intervals[data.intervals.length - 1]?.interval ?? "P1M";
  const hasCalculator = data.calculator !== null && data.checkoutEnabled && data.calculator.features.length > 0;
  return (
    <>
      <title>{data.product.name}</title>
      <div className="mb-8 flex flex-col gap-4">
        <div>
          <h1 className="text-balance font-semibold text-[32px] leading-tight tracking-[-0.03em]">
            {headline ?? data.product.name}
          </h1>
          <p className="mt-1 text-muted-foreground text-sm">
            {subtitle ?? <Trans>Choose how many instances you need and how often you pay.</Trans>}
          </p>
        </div>
        {data.intervals.length > 1 && (
          <fieldset className="inline-flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-full border border-input bg-muted/50 p-0.5">
            <legend className="sr-only">
              <Trans>Billing period</Trans>
            </legend>
            {data.intervals.map((entry) => (
              <label
                key={entry.interval}
                className={cn(
                  "relative flex min-h-9 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full px-4 font-medium text-sm has-focus-visible:ring-2 has-focus-visible:ring-ring",
                  interval === entry.interval
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <input
                  type="radio"
                  name="interval"
                  className="absolute inset-0 cursor-pointer opacity-0"
                  checked={interval === entry.interval}
                  onChange={() => setChosen(entry.interval)}
                />
                {i18n._(BILLING_LABELS[entry.interval])}
                {entry.discountPercent > 0 && (
                  <span className="text-xs opacity-80">{t`Save ${entry.discountPercent}%`}</span>
                )}
              </label>
            ))}
          </fieldset>
        )}
      </div>
      {data.plans.length === 0 && !hasCalculator ? (
        <EmptyState
          icon={Store}
          title={t`No plans are on sale yet`}
          description={<Trans>Contact the team to get a quote.</Trans>}
          action={<ContactSalesLink catalog={data} />}
        />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {data.plans.map((plan) => (
            <PlanCard key={plan.id} plan={plan} catalog={data} interval={interval} />
          ))}
          {hasCalculator && (
            <li className="flex flex-col gap-5 rounded-xl border border-dashed bg-card p-6">
              <div className="flex flex-col gap-1">
                <h2 className="font-semibold text-xl tracking-[-0.01em]">
                  <Trans>Build your own</Trans>
                </h2>
                <p className="text-pretty text-muted-foreground text-sm">
                  <Trans>Pick only the features you need and pay for those.</Trans>
                </p>
              </div>
              <p className="flex-1 text-muted-foreground text-sm">
                {plural(data.calculator?.features.length ?? 0, {
                  one: "# feature to choose from",
                  other: "# features to choose from",
                })}
              </p>
              <Link
                to="/$slug/buy"
                params={{ slug: data.product.slug }}
                search={{ plan: "custom", interval }}
                className={buttonVariants({ variant: "outline", size: "lg" })}
              >
                <SlidersHorizontal aria-hidden="true" />
                <Trans>Build your own</Trans>
              </Link>
            </li>
          )}
        </ul>
      )}
    </>
  );
}
