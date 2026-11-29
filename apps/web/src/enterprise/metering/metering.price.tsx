import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { Field, Input, Notice } from "@marquekey/ui/form.tsx";
import { safeHref } from "@marquekey/ui/safe-href.ts";
import { useQuery } from "@tanstack/react-query";
import { capabilitiesQuery } from "../../capabilities/capabilities.queries.ts";

export function useMeteringLocked(): boolean {
  const capabilities = useQuery(capabilitiesQuery);
  return capabilities.data?.items.find((item) => item.capability === "usage.metering")?.status !== "enabled";
}

export function MeterPriceField({
  id,
  value,
  currency,
  isChanged,
  onChange,
  error,
}: {
  id: string;
  value: string;
  currency: string;
  isChanged: boolean;
  onChange: (next: string) => void;
  error?: string | undefined;
}) {
  const { t } = useLingui();
  const isLocked = useMeteringLocked();
  const code = currency.toUpperCase();
  if (isLocked && !isChanged) {
    return (
      <Field
        label={t`Price per unit and month (${code})`}
        htmlFor={id}
        hint={t`Charging for usage needs a license with usage metering. The meter keeps measuring and exporting without one.`}
      >
        <Input id={id} value={value} disabled readOnly placeholder={t`Measure only`} />
      </Field>
    );
  }
  return (
    <Field
      label={t`Price per unit and month (${code})`}
      htmlFor={id}
      error={error}
      hint={t`Leave empty to only measure and export. A price charges the excess over the included units.`}
    >
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        placeholder={t`Measure only`}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

interface MissingPermission {
  resource: string;
  access: "read" | "write";
}

export function MeteringStripeProblem({ error }: { error: unknown }) {
  if (!(error instanceof ApiError) || error.code !== "metering_requires_stripe") {
    return null;
  }
  const missing = (error.problem.missing as MissingPermission[] | undefined) ?? [];
  const list = missing.map((item) => `${item.resource} (${item.access})`).join(", ");
  const link = safeHref(error.problem.formUrl as string | undefined);
  return (
    <Notice tone="warning">
      {missing.length === 0 ? (
        <Trans>Connect Stripe for this product and mode before you set a price.</Trans>
      ) : (
        <Trans>The Stripe key lacks these permissions: {list}.</Trans>
      )}
      {link && (
        <>
          {" "}
          <a className="underline underline-offset-4" href={link} target="_blank" rel="noreferrer">
            <Trans>Create a key with them</Trans>
          </a>
        </>
      )}
    </Notice>
  );
}
