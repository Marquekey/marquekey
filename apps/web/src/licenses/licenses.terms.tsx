import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { CountField, DaysField } from "../infra/amount-fields.tsx";
import { isCountInvalid, isDaysInvalid, optionalCount, parseDays, parseLimitValues } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useCan, useOwnsRecord } from "../infra/can.ts";
import { useProductCatalog } from "../infra/product-catalog.ts";
import { type Plan, planQuery } from "../plans/plans.queries.ts";
import { daysOf, secondsOfDays } from "../plans/plans.terms.ts";
import { useNames } from "./licenses.names.tsx";
import { LICENSES_KEY, type LicenseDetail, type Overrides } from "./licenses.queries.ts";

function optionalDays(text: string): number | null {
  const days = parseDays(text);
  return days === null ? null : secondsOfDays(days);
}

type FeatureChoice = "plan" | "add" | "remove";

function featureSource(code: string, license: LicenseDetail, planFeatures: ReadonlySet<string>) {
  if (license.overrides.featuresAdd.includes(code)) {
    return "added" as const;
  }
  if (license.overrides.featuresRemove.includes(code)) {
    return "removed" as const;
  }
  return planFeatures.has(code) ? ("plan" as const) : ("wildcard" as const);
}

const SOURCE_TONE = { added: "success", removed: "destructive", plan: "neutral", wildcard: "neutral" } as const;
const SOURCE_MARK = { added: "+ ", removed: "- ", plan: "", wildcard: "" } as const;

function termEnd(license: LicenseDetail): string {
  return license.contractEndsAt ? formatDate(license.contractEndsAt) : "-";
}

export function termsDiff(plan: Plan, license: LicenseDetail) {
  const effective = license.effective;
  const planFeatures = new Set(plan.features);
  const featureRows = [
    ...new Set([
      ...plan.features,
      ...license.overrides.featuresAdd,
      ...license.overrides.featuresRemove,
      ...(effective?.features ?? []),
    ]),
  ]
    .sort()
    .map((code) => ({
      code,
      isOn: effective ? effective.features.includes(code) : false,
      source: featureSource(code, license, planFeatures),
    }));
  const limitCodes = [...new Set([...Object.keys(plan.limits), ...Object.keys(license.overrides.limits)])].sort();
  const limitRows = limitCodes.map((code) => ({
    code,
    planValue: plan.limits[code] ?? null,
    value: license.overrides.limits[code] ?? plan.limits[code] ?? null,
    isOverridden: code in license.overrides.limits,
  }));
  return { featureRows, limitRows };
}

function OverridesDialog({
  license,
  plan,
  open,
  onClose,
}: {
  license: LicenseDetail;
  plan: Plan;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canManage = useCan("licenses:manage", "write", "mode", license.productId);
  const queryClient = useQueryClient();
  const names = useNames();
  const ids = { plan: useId(), ends: useId(), mac: useId(), doc: useId(), grace: useId() };
  const catalog = useProductCatalog(license.productId);
  const features = catalog.features.filter((feature) => !feature.archivedAt);
  const limits = catalog.limits.items.filter((limit) => !limit.archivedAt);
  const [planId, setPlanId] = useState(license.planId);
  const [endsOn, setEndsOn] = useState(license.contractEndsAt?.slice(0, 10) ?? "");
  const [choices, setChoices] = useState<Record<string, FeatureChoice>>(() => ({
    ...Object.fromEntries(license.overrides.featuresAdd.map((code) => [code, "add" as const])),
    ...Object.fromEntries(license.overrides.featuresRemove.map((code) => [code, "remove" as const])),
  }));
  const [limitValues, setLimitValues] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(license.overrides.limits).map(([code, value]) => [code, String(value)])),
  );
  const [maxActivations, setMaxActivations] = useState(license.overrides.maxActivations?.toString() ?? "");
  const [documentDays, setDocumentDays] = useState(
    license.overrides.documentSeconds ? String(daysOf(license.overrides.documentSeconds)) : "",
  );
  const [graceDays, setGraceDays] = useState(
    license.overrides.graceSeconds !== null ? String(daysOf(license.overrides.graceSeconds)) : "",
  );
  const isInvalid =
    Object.values(limitValues).some(isCountInvalid) ||
    isCountInvalid(maxActivations) ||
    isDaysInvalid(documentDays) ||
    isDaysInvalid(graceDays);
  const save = useMutation({
    mutationFn: () => {
      const overrides: Overrides = {
        featuresAdd: Object.entries(choices)
          .filter(([, choice]) => choice === "add")
          .map(([code]) => code),
        featuresRemove: Object.entries(choices)
          .filter(([, choice]) => choice === "remove")
          .map(([code]) => code),
        limits: parseLimitValues(limitValues),
        maxActivations: optionalCount(maxActivations),
        documentSeconds: optionalDays(documentDays),
        graceSeconds: optionalDays(graceDays),
      };
      return api("PATCH", `/v1/licenses/${license.id}`, {
        ...(planId !== license.planId ? { planId } : {}),
        ...(endsOn && license.term === "fixed"
          ? { contractEndsAt: new Date(`${endsOn}T23:59:59Z`).toISOString() }
          : {}),
        overrides,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: LICENSES_KEY });
      onClose();
    },
  });
  const sameProductPlans = names.plans.filter(
    (item) => item.productId === license.productId && (!item.archivedAt || item.id === license.planId),
  );
  return (
    <Dialog
      open={open}
      onClose={() => {
        save.reset();
        onClose();
      }}
      size="screen"
      title={t`Edit terms`}
      description={t`Change what this license gets compared to its plan. The instance receives it on its next refresh, with no new key.`}
    >
      <form
        className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t`Plan`} htmlFor={ids.plan} error={fieldMessageOf(save.error, "planId")}>
            <Select id={ids.plan} value={planId} onChange={(e) => setPlanId(e.target.value)}>
              {sameProductPlans.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          {license.term === "fixed" && (
            <Field label={t`Ends on`} htmlFor={ids.ends} error={fieldMessageOf(save.error, "contractEndsAt")}>
              <Input id={ids.ends} type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
            </Field>
          )}
          <CountField
            id={ids.mac}
            label={t`Activations`}
            hint={t`Plan: ${plan.maxActivations}. Empty keeps the plan value.`}
            value={maxActivations}
            onChange={setMaxActivations}
          />
          <DaysField
            id={ids.doc}
            label={t`Document life (days)`}
            hint={t`Plan: ${daysOf(plan.documentSeconds)}. Empty keeps the plan value.`}
            value={documentDays}
            onChange={setDocumentDays}
          />
          <DaysField
            id={ids.grace}
            label={t`Grace (days)`}
            hint={t`Plan: ${daysOf(plan.graceSeconds)}. Empty keeps the plan value.`}
            value={graceDays}
            onChange={setGraceDays}
          />
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Features</Trans>
          </legend>
          {features.map((feature) => {
            const choiceId = `feature-${feature.id}`;
            return (
              <div key={feature.id} className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={choiceId}>
                  <code translate="no" className="font-mono text-xs">
                    {feature.code}
                  </code>
                </label>
                <div className="w-44">
                  <Select
                    id={choiceId}
                    value={choices[feature.code] ?? "plan"}
                    onChange={(e) =>
                      setChoices((current) => ({ ...current, [feature.code]: e.target.value as FeatureChoice }))
                    }
                  >
                    <option value="plan">{plan.features.includes(feature.code) ? t`Plan: on` : t`Plan default`}</option>
                    <option value="add">{t`Always on`}</option>
                    <option value="remove">{t`Always off`}</option>
                  </Select>
                </div>
              </div>
            );
          })}
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Limits</Trans>
          </legend>
          {limits.map((limit) => {
            const inputId = `limit-${limit.id}`;
            return (
              <div key={limit.id} className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={inputId}>
                  <code translate="no" className="font-mono text-xs">
                    {limit.code}
                  </code>
                  <span className="ml-2 text-muted-foreground text-xs">
                    {plan.limits[limit.code] === undefined ? t`Plan: unlimited` : t`Plan: ${plan.limits[limit.code]}`}
                  </span>
                </label>
                <Input
                  id={inputId}
                  className="w-32"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={t`Plan value`}
                  aria-invalid={isCountInvalid(limitValues[limit.code] ?? "") || undefined}
                  value={limitValues[limit.code] ?? ""}
                  onChange={(e) => setLimitValues((current) => ({ ...current, [limit.code]: e.target.value }))}
                />
                {isCountInvalid(limitValues[limit.code] ?? "") && (
                  <p className="w-full text-destructive text-xs">
                    <Trans>Write a whole number with no separators, like 1000.</Trans>
                  </p>
                )}
              </div>
            );
          })}
        </fieldset>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage || isInvalid} isLoading={save.isPending}>
            <Trans>Save terms</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function LicenseTerms({ license }: { license: LicenseDetail }) {
  const { t } = useLingui();
  const isOwned = useOwnsRecord(license.resellerId);
  const canManage = useCan("licenses:manage", "write", "mode", license.productId) && isOwned;
  const [isEditing, setIsEditing] = useState(false);
  const plan = useQuery(planQuery(license.planId));
  if (!plan.data) {
    return null;
  }
  const { featureRows, limitRows } = termsDiff(plan.data, license);
  const effective = license.effective;
  return (
    <>
      <ListCard
        title={t`Terms`}
        description={t`What this license gets today: the plan, plus the changes made for this customer.`}
        action={
          canManage && (
            <Button size="sm" variant="outline" onClick={() => setIsEditing(true)}>
              <Trans>Edit terms</Trans>
            </Button>
          )
        }
      >
        {effective && (
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <dt className="text-muted-foreground">
              <Trans>Plan</Trans>
            </dt>
            <dd>{plan.data.name}</dd>
            <dt className="text-muted-foreground">
              <Trans>Activations</Trans>
            </dt>
            <dd>
              {effective.maxActivations}
              {license.overrides.maxActivations !== null && (
                <Badge tone="outline" className="ml-2">
                  <Trans>Changed</Trans>
                </Badge>
              )}
            </dd>
            <dt className="text-muted-foreground">
              <Trans>Document life</Trans>
            </dt>
            <dd>{plural(daysOf(effective.documentSeconds), { one: "# day", other: "# days" })}</dd>
            <dt className="text-muted-foreground">
              <Trans>Grace</Trans>
            </dt>
            <dd>{plural(daysOf(effective.graceSeconds), { one: "# day", other: "# days" })}</dd>
            <dt className="text-muted-foreground">
              <Trans>Term</Trans>
            </dt>
            <dd>{license.term === "perpetual" ? t`Perpetual` : termEnd(license)}</dd>
          </dl>
        )}
        <div>
          <h3 className="mb-2 font-medium text-sm">
            <Trans>Features</Trans>
          </h3>
          {featureRows.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              <Trans>No features.</Trans>
            </p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {featureRows.map((row) => (
                <li key={row.code}>
                  <Badge tone={SOURCE_TONE[row.source]}>
                    <code translate="no" className="font-mono">
                      {SOURCE_MARK[row.source]}
                      {row.code}
                    </code>
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="mb-2 font-medium text-sm">
            <Trans>Limits</Trans>
          </h3>
          {limitRows.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              <Trans>No limits.</Trans>
            </p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {limitRows.map((row) => (
                <li key={row.code} className="flex flex-wrap items-center gap-2">
                  <code translate="no" className="font-mono text-xs">
                    {row.code}
                  </code>
                  <span>{row.value ?? t`unlimited`}</span>
                  {row.isOverridden && (
                    <span className="text-muted-foreground text-xs">
                      <Trans>Plan: {row.planValue ?? t`unlimited`}</Trans>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </ListCard>
      <OverridesDialog
        key={license.revision}
        license={license}
        plan={plan.data}
        open={isEditing}
        onClose={() => setIsEditing(false)}
      />
    </>
  );
}
