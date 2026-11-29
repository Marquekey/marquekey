import { Trans, useLingui } from "@lingui/react/macro";
import { Checkbox, Field, Input, Notice, Radio } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useQuery } from "@tanstack/react-query";
import { capabilitiesQuery } from "../capabilities/capabilities.queries.ts";
import { parseCount } from "../infra/amounts.ts";
import type { Limit } from "../products/products.queries.ts";
import type { Plan } from "./plans.queries.ts";
import type { Ceiling, CeilingViolation, ResellerTopology } from "./plans.terms.ts";

type LicensingModel = Plan["licensingModel"];

export function LicensingModelField({
  id,
  plan,
  value,
  onChange,
}: {
  id: string;
  plan: Plan | null;
  value: LicensingModel;
  onChange: (model: LicensingModel) => void;
}) {
  const { t } = useLingui();
  const capabilities = useQuery(capabilitiesQuery);
  if (plan?.isSystem || plan?.kind === "reseller") {
    return null;
  }
  const gate = capabilities.data?.items.find((item) => item.capability === "licenses.floating");
  const isLocked = gate?.status === "locked";
  return (
    <Field
      label={t`How instances are counted`}
      htmlFor={id}
      hint={
        isLocked
          ? t`Floating licenses are not included in your Marquekey license.`
          : t`Floating shares a pool of places among any number of machines.`
      }
    >
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value as LicensingModel)}>
        <option value="node_locked">{t`One place per machine`}</option>
        <option value="floating" disabled={isLocked && plan?.licensingModel !== "floating"}>
          {t`Floating pool`}
        </option>
      </Select>
    </Field>
  );
}

export function ResellerTopologyField({
  value,
  isFixed,
  onChange,
}: {
  value: ResellerTopology;
  isFixed: boolean;
  onChange: (topology: ResellerTopology) => void;
}) {
  const { t } = useLingui();
  return (
    <fieldset className="flex flex-col gap-1" disabled={isFixed}>
      <legend className="mb-1 font-medium text-sm">
        <Trans>Where the reseller runs</Trans>
      </legend>
      <Radio
        name="reseller-topology"
        label={t`On this server, with its own users, store and host`}
        checked={value === "tenant"}
        onChange={() => onChange("tenant")}
      />
      <Radio
        name="reseller-topology"
        label={t`On its own Marquekey server`}
        checked={value === "server"}
        onChange={() => onChange("server")}
      />
    </fieldset>
  );
}

export function ActivationsField({
  id,
  isFloating,
  value,
  onChange,
  error,
}: {
  id: string;
  isFloating: boolean;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
}) {
  const { t } = useLingui();
  return (
    <Field
      label={isFloating ? t`Pool size` : t`Activations`}
      htmlFor={id}
      error={error}
      hint={
        isFloating ? t`Instances that can hold a lease at the same time.` : t`Instances that can run at the same time.`
      }
    >
      <Input
        id={id}
        data-violation="activations"
        inputMode="numeric"
        required
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

export function LicensingNotices({ value, plan }: { value: LicensingModel; plan: Plan | null }) {
  const isFloating = value === "floating";
  return (
    <>
      {isFloating && (
        <Notice tone="info">
          <Trans>
            Documents of a floating plan end with their lease and have no grace, so an instance without network stops
            when its lease ends unless it borrowed a place.
          </Trans>
        </Notice>
      )}
      {plan !== null && plan.licensingModel !== value && (
        <Notice tone="warning">
          {isFloating ? (
            <Trans>
              Running instances keep their document and join the pool on their next refresh. Those that find no place
              keep working until that document ends.
            </Trans>
          ) : (
            <Trans>Saving closes every lease of this plan. Instances then count as activations.</Trans>
          )}
        </Notice>
      )}
    </>
  );
}

export function LimitsSection({
  catalog,
  values,
  onChange,
  enabledCodes,
  errors,
}: {
  catalog: Limit[];
  values: Record<string, string>;
  onChange: (update: (current: Record<string, string>) => Record<string, string>) => void;
  enabledCodes: ReadonlySet<string>;
  errors: Readonly<Record<string, string>>;
}) {
  const { t } = useLingui();
  return (
    <FormSection
      title={t`Limits`}
      description={t`Caps for the numbers in the catalog. Leave a limit off to keep it unlimited.`}
    >
      {catalog.map((limit) => {
        const isAvailable = limit.featureCode === null || enabledCodes.has(limit.featureCode);
        const inputId = `limit-${limit.id}`;
        const isOn = limit.code in values;
        const isInvalid = isOn && isAvailable && parseCount(values[limit.code] ?? "") === null;
        const serverError = isOn && isAvailable ? errors[limit.code] : undefined;
        return (
          <div key={limit.id} className="flex flex-wrap items-center gap-3">
            <Checkbox
              label={
                <code translate="no" className="font-mono text-xs">
                  {limit.code}
                </code>
              }
              disabled={!isAvailable}
              checked={isOn && isAvailable}
              onChange={(e) =>
                onChange((current) => {
                  const { [limit.code]: _removed, ...rest } = current;
                  return e.target.checked ? { ...rest, [limit.code]: "1" } : rest;
                })
              }
            />
            {isOn && isAvailable && (
              <>
                <label htmlFor={inputId} className="sr-only">
                  {t`Value for ${limit.code}`}
                </label>
                <Input
                  id={inputId}
                  data-violation={`limit:${limit.code}`}
                  inputMode="numeric"
                  className="w-28"
                  autoComplete="off"
                  aria-invalid={isInvalid || serverError !== undefined || undefined}
                  aria-describedby={isInvalid || serverError !== undefined ? `${inputId}-error` : undefined}
                  value={values[limit.code] ?? ""}
                  onChange={(e) => onChange((current) => ({ ...current, [limit.code]: e.target.value }))}
                />
                {limit.unit && <span className="text-muted-foreground text-xs">{limit.unit}</span>}
                {(isInvalid || serverError !== undefined) && (
                  <p id={`${inputId}-error`} className="w-full text-destructive text-xs">
                    {isInvalid ? <Trans>Write a whole number with no separators, like 1000.</Trans> : serverError}
                  </p>
                )}
              </>
            )}
            {!isAvailable && (
              <span className="text-muted-foreground text-xs">
                <Trans>Needs the feature {limit.featureCode}</Trans>
              </span>
            )}
          </div>
        );
      })}
      {catalog.length === 0 && (
        <p className="text-muted-foreground text-sm">
          <Trans>This product has no limits yet.</Trans>
        </p>
      )}
    </FormSection>
  );
}

export function useViolationText(): (violation: CeilingViolation) => string {
  const { t } = useLingui();
  return (violation) => {
    if (violation.kind === "feature") {
      return t`Feature ${violation.key} is not in the certificate`;
    }
    return violation.kind === "limit"
      ? t`${violation.key}: ${violation.value} is above ${violation.max}`
      : t`Activations: ${violation.value} is above ${violation.max}`;
  };
}

export function CeilingSection({ ceiling, violations }: { ceiling: Ceiling; violations: CeilingViolation[] }) {
  const { t } = useLingui();
  const violationText = useViolationText();
  return (
    <FormSection
      title={t`Certificate ceiling`}
      description={t`The signing certificate caps what any license can carry. Terms above it are rejected.`}
    >
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <dt className="text-muted-foreground">
          <Trans>Features</Trans>
        </dt>
        <dd>{ceiling.features.includes("*") ? t`All` : ceiling.features.join(", ") || "-"}</dd>
        <dt className="text-muted-foreground">
          <Trans>Activations</Trans>
        </dt>
        <dd>{ceiling.mac}</dd>
        {Object.entries(ceiling.limits).map(([code, max]) => (
          <div key={code} className="contents">
            <dt className="text-muted-foreground">{code}</dt>
            <dd>{max}</dd>
          </div>
        ))}
      </dl>
      {violations.length > 0 && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-sm">
          <p className="font-medium">
            <Trans>These terms are above the ceiling:</Trans>
          </p>
          <ul className="mt-1 list-disc pl-5">
            {violations.map((violation) => (
              <li key={`${violation.kind}-${violation.key}`}>{violationText(violation)}</li>
            ))}
          </ul>
        </div>
      )}
    </FormSection>
  );
}
