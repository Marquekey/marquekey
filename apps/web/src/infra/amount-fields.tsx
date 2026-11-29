import { useLingui } from "@lingui/react/macro";
import { Field, Input } from "@marquekey/ui/form.tsx";
import type { ReactNode } from "react";
import { isAmountInvalid, isCountInvalid, isDaysInvalid } from "./amounts.ts";

interface InputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  disabled?: boolean;
  required?: boolean;
}

function InvalidHint({ children }: { children: ReactNode }) {
  return <span className="text-destructive">{children}</span>;
}

export function MoneyField({
  id,
  label,
  value,
  onChange,
  hint,
  disabled,
  required,
  currency,
}: InputProps & { currency: string }) {
  const { t } = useLingui();
  const isInvalid = isAmountInvalid(value, currency);
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={
        isInvalid ? (
          <InvalidHint>{t`Write the amount with at most one separator and no thousands separators, like 1500 or 1500.50.`}</InvalidHint>
        ) : (
          hint
        )
      }
    >
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        disabled={disabled}
        required={required}
        aria-invalid={isInvalid || undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

export function CountField({ id, label, value, onChange, hint, disabled, required }: InputProps) {
  const { t } = useLingui();
  const isInvalid = isCountInvalid(value);
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={isInvalid ? <InvalidHint>{t`Write a whole number with no separators, like 1000.`}</InvalidHint> : hint}
    >
      <Input
        id={id}
        inputMode="numeric"
        autoComplete="off"
        disabled={disabled}
        required={required}
        aria-invalid={isInvalid || undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

export function DaysField({ id, label, value, onChange, hint, disabled, required }: InputProps) {
  const { t } = useLingui();
  const isInvalid = isDaysInvalid(value);
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={isInvalid ? <InvalidHint>{t`Write a number of days, like 30 or 0.5.`}</InvalidHint> : hint}
    >
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        disabled={disabled}
        required={required}
        aria-invalid={isInvalid || undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
