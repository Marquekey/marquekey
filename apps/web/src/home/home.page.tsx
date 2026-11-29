import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney } from "@marquekey/platform/money";
import { Badge } from "@marquekey/ui/badge.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Notice } from "@marquekey/ui/form.tsx";
import { formatDate, formatNumber } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { House, Package } from "lucide-react";
import { useState } from "react";
import { useAllows } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf, useAllItems } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { useVendorRole } from "../infra/session.ts";
import type { LicenseListSearch } from "../licenses/licenses.search.ts";
import { onboardingQuery } from "../onboarding/onboarding.queries.ts";
import { goLiveChecklistQuery, type Product, productListQuery } from "../products/products.queries.ts";
import {
  activeLicensesQuery,
  COUNT_CEILING,
  type Count,
  DAYS_SHOWN,
  expiringLicensesQuery,
  overLimitLicensesQuery,
  perDay,
  recentActivationsQuery,
  revenueSummaryQuery,
  trialsSummaryQuery,
} from "./home.queries.ts";

export const route = "/";

export const nav: NavEntry = { section: "home", label: msg`Home`, icon: House };

function Stat({ label, value, search }: { label: string; value: Count | undefined; search: LicenseListSearch }) {
  const text = value ? `${formatNumber(value.count)}${value.hasMore ? "+" : ""}` : "-";
  return (
    <Link
      to="/licenses"
      search={search}
      className="flex flex-col gap-1 rounded-xl border bg-card p-4 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="text-muted-foreground text-sm">{label}</span>
      <span className="font-semibold text-3xl tabular-nums tracking-tight">{text}</span>
    </Link>
  );
}

function Figure({ label, value, hint, to }: { label: string; value: string; hint?: string; to: string }) {
  return (
    <Link
      to={to}
      className="flex flex-col gap-1 rounded-xl border bg-card p-4 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="text-muted-foreground text-sm">{label}</span>
      <span className="font-semibold text-3xl tabular-nums tracking-tight">{value}</span>
      {hint ? <span className="text-muted-foreground text-xs">{hint}</span> : null}
    </Link>
  );
}

export function BusinessCards({ productId }: { productId: string | null }) {
  const { t, i18n } = useLingui();
  const revenue = useQuery(revenueSummaryQuery(productId)).data;
  const trials = useQuery(trialsSummaryQuery(productId)).data;
  const totals = revenue?.totals.map((total) => formatMoney(total.mrr, total.currency, i18n.locale));
  const money = totals?.join(" + ") || (revenue ? formatNumber(0) : "-");
  const rate = trials?.totals.conversionRate;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Figure
        label={t`Estimated MRR`}
        value={money}
        hint={t`An estimate. Stripe has the final numbers.`}
        to="/sales/subscriptions"
      />
      <Figure
        label={t`Active trials`}
        value={trials ? formatNumber(trials.totals.active) : "-"}
        hint={
          rate === null || rate === undefined
            ? t`No trials started this month.`
            : t`${formatNumber(rate * 100, { maximumFractionDigits: 0 })}% of this month's trials converted.`
        }
        to="/sales/trials"
      />
      <Figure
        label={t`Failed payments`}
        value={revenue ? formatNumber(revenue.failedPayments) : "-"}
        to="/sales/subscriptions"
      />
      <Figure
        label={t`Renewals this month`}
        value={revenue ? formatNumber(revenue.renewalsThisMonth) : "-"}
        to="/sales/orders"
      />
    </div>
  );
}

function ActivationsPerDay({ productId }: { productId: string | null }) {
  const { t } = useLingui();
  const [now] = useState(() => new Date());
  const since = new Date(now.getTime() - (DAYS_SHOWN - 1) * 86_400_000).toISOString().slice(0, 10);
  const events = useQuery(recentActivationsQuery(productId, `${since}T00:00:00.000Z`));
  const days = perDay(events.data?.data ?? [], DAYS_SHOWN, now);
  const peak = Math.max(1, ...days.map((day) => day.count));
  return (
    <ListCard title={t`Activations per day`} description={t`New instances in the last ${DAYS_SHOWN} days.`}>
      <ul className="flex flex-col gap-2">
        {days.map((day) => (
          <li key={day.day} className="grid grid-cols-[6rem_1fr_2rem] items-center gap-3 text-sm">
            <span className="text-muted-foreground">
              {formatDate(day.day, { month: "short", day: "numeric", timeZone: "UTC" })}
            </span>
            <span aria-hidden="true" className="h-2 rounded-full bg-muted">
              <span
                className="block h-full rounded-full bg-primary"
                style={{ width: `${(day.count / peak) * 100}%` }}
              />
            </span>
            <span className="text-right tabular-nums">{day.count}</span>
          </li>
        ))}
      </ul>
      {events.data?.nextCursor && (
        <p className="text-muted-foreground text-xs">
          <Trans>Showing the latest activations only. The counts can be higher.</Trans>
        </p>
      )}
    </ListCard>
  );
}

function PendingBadge({ product }: { product: Product }) {
  const checklist = useQuery(goLiveChecklistQuery(product.id));
  const left = checklist.data?.items.filter((item) => item.required && !item.done).length ?? 0;
  if (left === 0) {
    return (
      <Badge tone="warning" hasGlyph className="ml-auto">
        <Trans>Test only</Trans>
      </Badge>
    );
  }
  return (
    <Badge tone="destructive" hasGlyph className="ml-auto">
      <Trans>{left} to do</Trans>
    </Badge>
  );
}

function GoLive() {
  const { t } = useLingui();
  const products = useAllItems(productListQuery(false)).items;
  const pending = products.filter((product) => !product.modes.some((mode) => mode.mode === "live" && mode.wentLiveAt));
  if (pending.length === 0) {
    return null;
  }
  return (
    <ListCard
      title={t`Go live`}
      description={t`These products still run in test mode only. Open one to see what is left before going live.`}
    >
      <ul className="flex flex-col divide-y rounded-lg border">
        {pending.map((product) => (
          <li key={product.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <Package aria-hidden="true" className="size-4 text-muted-foreground" />
            <Link to={`/products/${product.id}`} className="font-medium underline-offset-4 hover:underline">
              {product.name}
            </Link>
            <PendingBadge product={product} />
          </li>
        ))}
      </ul>
    </ListCard>
  );
}

function ResumeSetup() {
  const canSeeSetup = useAllows("onboarding.get");
  const progress = useQuery({ ...onboardingQuery, enabled: canSeeSetup }).data;
  const role = useVendorRole();
  if (!progress || progress.id === null || progress.step === "done" || (role !== "owner" && role !== "admin")) {
    return null;
  }
  return (
    <Notice tone="info">
      <span className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1">
          <Trans>Your guided setup is not finished. Pick it up where you left off.</Trans>
        </span>
        <LinkButton to="/onboarding" size="sm">
          <Trans>Continue setup</Trans>
        </LinkButton>
      </span>
    </Notice>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const productId = useProductScope();
  const products = useInfiniteQuery(productListQuery(false));
  const active = useQuery(activeLicensesQuery(productId));
  const expiring = useQuery(expiringLicensesQuery(productId));
  const over = useQuery(overLimitLicensesQuery(productId));
  const hasNoProducts = products.isSuccess && itemsOf(products.data).length === 0;
  return (
    <>
      <title>{t`Home`}</title>
      <PageHeader
        icon={House}
        title={t`Home`}
        description={
          mode === "live"
            ? t`How your live licenses are doing.`
            : t`Test mode: a safe place to build and try. Nothing here reaches customers.`
        }
      />
      {hasNoProducts ? (
        <EmptyState
          icon={Package}
          title={t`Start with your first product`}
          description={t`A product is the software you license. Add its features, make a plan, then issue a license.`}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <LinkButton to="/onboarding">
                <Trans>Start guided setup</Trans>
              </LinkButton>
              <LinkButton to="/products" variant="outline">
                <Trans>Create a product</Trans>
              </LinkButton>
            </div>
          }
        />
      ) : (
        <div className="flex flex-col gap-6">
          <ResumeSetup />
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={t`Active licenses`} value={active.data} search={{ status: "active" }} />
            <Stat
              label={t`Ending in 30 days`}
              value={expiring.data}
              search={{ status: "active", expiringWithinDays: 30 }}
            />
            <Stat label={t`Over a limit`} value={over.data} search={{ overLimit: true }} />
          </div>
          <BusinessCards productId={productId} />
          <p className="-mt-3 text-muted-foreground text-xs">
            <Trans>Counts stop at {COUNT_CEILING}.</Trans>
          </p>
          <div className="grid gap-6 lg:grid-cols-2">
            <ActivationsPerDay productId={productId} />
            {mode === "test" && <GoLive />}
          </div>
        </div>
      )}
    </>
  );
}
