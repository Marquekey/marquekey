import { i18n } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { Checkbox, Input, Radio } from "@marquekey/ui/form.tsx";
import { Minus, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { BILLING_LABELS } from "../infra/intervals.ts";
import { formatMoney } from "../infra/money.ts";
import type { Billing, CatalogAddon, CatalogPlan, StoreCatalog } from "../infra/types.ts";

const CHOICE = "rounded-lg border px-3 has-checked:border-ring has-checked:bg-accent";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5">
      <h2 className="font-semibold text-base">{title}</h2>
      {children}
    </section>
  );
}

function Stepper({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const { t } = useLingui();
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="icon-md"
        aria-label={t`Fewer ${label}`}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        <Minus aria-hidden="true" />
      </Button>
      <Input
        id={id}
        aria-label={label}
        inputMode="numeric"
        className="w-20 text-center tabular-nums"
        value={text ?? String(value)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setText(event.target.value);
          const next = Number(event.target.value);
          if (event.target.value !== "" && Number.isInteger(next) && next >= min && next <= max) {
            onChange(next);
          }
        }}
        onBlur={() => setText(null)}
      />
      <Button
        type="button"
        variant="outline"
        size="icon-md"
        aria-label={t`More ${label}`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        <Plus aria-hidden="true" />
      </Button>
    </div>
  );
}

export function PlanSection({
  uid,
  catalog,
  plan,
  isCustom,
  onPlan,
  onCustom,
}: {
  uid: string;
  catalog: StoreCatalog;
  plan: CatalogPlan | null;
  isCustom: boolean;
  onPlan: (slug: string) => void;
  onCustom: () => void;
}) {
  const { t } = useLingui();
  const hasCalculator = catalog.calculator !== null && catalog.calculator.features.length > 0;
  return (
    <Section title={t`Plan`}>
      <div role="radiogroup" aria-label={t`Plan`} className="grid gap-2 sm:grid-cols-2">
        {catalog.plans
          .filter((entry) => !entry.contactSalesOnly)
          .map((entry) => (
            <Radio
              key={entry.id}
              name={`${uid}-plan`}
              label={entry.name}
              checked={plan?.id === entry.id}
              onChange={() => onPlan(entry.slug)}
              className={CHOICE}
            />
          ))}
        {hasCalculator && (
          <Radio
            name={`${uid}-plan`}
            label={t`Build your own`}
            checked={isCustom}
            onChange={onCustom}
            className={`${CHOICE} border-dashed`}
          />
        )}
      </div>
      {plan?.description && <p className="text-muted-foreground text-sm">{plan.description}</p>}
    </Section>
  );
}

export function FeaturesSection({
  catalog,
  features,
  onChange,
}: {
  catalog: StoreCatalog;
  features: string[];
  onChange: (features: string[]) => void;
}) {
  const { t } = useLingui();
  return (
    <Section title={t`Features`}>
      <ul className="flex flex-col gap-1">
        {catalog.calculator?.features.map((feature) => (
          <li key={feature.code} className="flex items-center justify-between gap-3">
            <Checkbox
              label={feature.label}
              checked={features.includes(feature.code)}
              onChange={(event) =>
                onChange(
                  event.target.checked ? [...features, feature.code] : features.filter((key) => key !== feature.code),
                )
              }
            />
            <span className="text-muted-foreground text-sm tabular-nums">
              {formatMoney(feature.monthlyAmount, catalog.currency)}
            </span>
          </li>
        ))}
      </ul>
      {features.length === 0 && (
        <p className="text-muted-foreground text-sm">
          <Trans>Choose at least one feature.</Trans>
        </p>
      )}
    </Section>
  );
}

export function BillingSection({
  uid,
  catalog,
  allowed,
  billing,
  onChange,
}: {
  uid: string;
  catalog: StoreCatalog;
  allowed: Billing[];
  billing: Billing | null;
  onChange: (billing: Billing) => void;
}) {
  const { t } = useLingui();
  return (
    <Section title={t`Billing`}>
      <div role="radiogroup" aria-label={t`Billing`} className="grid gap-2 sm:grid-cols-2">
        {allowed.map((value) => {
          const discount = catalog.intervals.find((entry) => entry.interval === value)?.discountPercent ?? 0;
          return (
            <Radio
              key={value}
              name={`${uid}-billing`}
              label={
                <>
                  {i18n._(BILLING_LABELS[value])}
                  {discount > 0 && <span className="ml-2 text-success text-xs">{t`Save ${discount}%`}</span>}
                </>
              }
              checked={billing === value}
              onChange={() => onChange(value)}
              className={CHOICE}
            />
          );
        })}
      </div>
    </Section>
  );
}

export function InstancesSection({
  uid,
  catalog,
  plan,
  instances,
  offline,
  onInstances,
  onOffline,
}: {
  uid: string;
  catalog: StoreCatalog;
  plan: CatalogPlan | null;
  instances: number;
  offline: boolean;
  onInstances: (value: number) => void;
  onOffline: (value: boolean) => void;
}) {
  const { t } = useLingui();
  return (
    <Section title={t`Instances`}>
      <div className="flex flex-wrap items-center gap-3">
        <Stepper
          id={`${uid}-instances`}
          label={t`instances`}
          value={instances}
          min={1}
          max={catalog.instancesMax}
          onChange={onInstances}
        />
        <p className="text-muted-foreground text-sm">
          <Trans>One license for each place you install the product.</Trans>
        </p>
      </div>
      {plan?.allowsOffline && (
        <Checkbox
          label={t`My instance has no network access`}
          checked={offline}
          onChange={(event) => onOffline(event.target.checked)}
        />
      )}
    </Section>
  );
}

export function ExtrasSection({
  uid,
  catalog,
  addons,
  perpetual,
  units,
  onChange,
}: {
  uid: string;
  catalog: StoreCatalog;
  addons: CatalogAddon[];
  perpetual: boolean;
  units: Record<string, number>;
  onChange: (units: Record<string, number>) => void;
}) {
  const { t } = useLingui();
  return (
    <Section title={t`Extras`}>
      <ul className="flex flex-col gap-3">
        {addons.map((addon) => {
          const price = formatMoney((perpetual ? addon.unitOnce : addon.unitMonthly) ?? 0, catalog.currency);
          return (
            <li key={addon.id} className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium text-sm">{addon.label}</p>
                <p className="text-muted-foreground text-xs tabular-nums">
                  {perpetual ? t`${price} per unit, once` : t`${price} per unit, per month`}
                </p>
              </div>
              <Stepper
                id={`${uid}-${addon.id}`}
                label={addon.label}
                value={units[addon.id] ?? 0}
                min={0}
                max={addon.maxUnits}
                onChange={(value) => onChange({ ...units, [addon.id]: value })}
              />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

export function SupportSection({
  uid,
  catalog,
  included,
  support,
  onChange,
}: {
  uid: string;
  catalog: StoreCatalog;
  included: string | null;
  support: string | null;
  onChange: (slug: string) => void;
}) {
  const { t } = useLingui();
  const floor = catalog.supportLevels.find((entry) => entry.slug === included)?.rank ?? 0;
  const priceOf = (level: StoreCatalog["supportLevels"][number]) => {
    if (level.slug === included) {
      return t`Included`;
    }
    if (level.monthlyAmount === 0) {
      return t`Free`;
    }
    const price = formatMoney(level.monthlyAmount, catalog.currency);
    return t`${price} per month`;
  };
  return (
    <Section title={t`Support`}>
      <div role="radiogroup" aria-label={t`Support`} className="flex flex-col gap-2">
        {catalog.supportLevels
          .filter((level) => level.rank >= floor)
          .map((level) => (
            <Radio
              key={level.slug}
              name={`${uid}-support`}
              label={
                <span className="flex flex-col">
                  <span>
                    {level.name}
                    <span className="ml-2 text-muted-foreground tabular-nums">{priceOf(level)}</span>
                  </span>
                  {level.channels && <span className="text-muted-foreground text-xs">{level.channels}</span>}
                </span>
              }
              checked={support === level.slug}
              onChange={() => onChange(level.slug)}
              className={`${CHOICE} py-2`}
            />
          ))}
      </div>
    </Section>
  );
}
