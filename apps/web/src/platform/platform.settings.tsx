import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Switch } from "@marquekey/ui/switch.tsx";
import { useEffect, useId, useState } from "react";

interface SettingSchema {
  type?: string;
  minimum?: number;
  maximum?: number;
  enum?: string[];
  items?: SettingSchema;
  minItems?: number;
  maxItems?: number;
}

export interface Setting {
  name: string;
  label: string;
  group: string;
  value: unknown;
  default: unknown;
  isDefault: boolean;
  isReadOnly: boolean;
  isPlanControlled: boolean;
  schema: SettingSchema;
}

export interface SettingChange {
  name: string;
  value: unknown;
}

const UNITS: [RegExp, MessageDescriptor][] = [
  [/Seconds$/, msg`seconds`],
  [/Minutes$/, msg`minutes`],
  [/Hours$/, msg`hours`],
  [/Days$/, msg`days`],
  [/Months$/, msg`months`],
  [/Bytes$/, msg`bytes`],
];

const INPUT_MODES: Record<string, "numeric" | "decimal"> = { integer: "numeric", number: "decimal" };

type Draft = Record<string, string | boolean>;

function draftOf(setting: Setting): string | boolean {
  if (typeof setting.value === "boolean") {
    return setting.value;
  }
  if (Array.isArray(setting.value)) {
    return setting.value.join(", ");
  }
  return String(setting.value ?? "");
}

function isNumberAllowed(schema: SettingSchema, value: number): boolean {
  const { minimum, maximum } = schema;
  return (
    !Number.isNaN(value) &&
    (schema.type !== "integer" || Number.isInteger(value)) &&
    (minimum === undefined || value >= minimum) &&
    (maximum === undefined || value <= maximum)
  );
}

export function parsedDraft(setting: Setting, draft: string | boolean): { value: unknown } | null {
  if (typeof draft === "boolean") {
    return { value: draft };
  }
  const isNumber = (setting.schema.type ?? "") in INPUT_MODES;
  if (setting.schema.type === "array") {
    const parts = draft
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    const items = setting.schema.items ?? {};
    const isNumeric = (items.type ?? "") in INPUT_MODES;
    const values = parts.map((part) => (isNumeric ? Number(part) : part));
    const { minItems = 0, maxItems = Number.POSITIVE_INFINITY } = setting.schema;
    const isCountAllowed = values.length >= minItems && values.length <= maxItems;
    const areItemsAllowed = values.every((value) => typeof value !== "number" || isNumberAllowed(items, value));
    return isCountAllowed && areItemsAllowed ? { value: values } : null;
  }
  if (isNumber) {
    const value = Number(draft);
    return draft.trim() === "" || !isNumberAllowed(setting.schema, value) ? null : { value };
  }
  return { value: draft };
}

function formatValue(value: unknown): string {
  return Array.isArray(value) ? value.join(", ") : String(value);
}

function settingInputId(prefix: string, name: string): string {
  return `${prefix}-${name.replaceAll(".", "-")}`;
}

function useRangeHint(setting: Setting): string {
  const { t, i18n } = useLingui();
  const unitDescriptor = UNITS.find(([pattern]) => pattern.test(setting.name))?.[1];
  const unit = unitDescriptor ? ` ${i18n._(unitDescriptor)}` : "";
  const defaultText = formatValue(setting.default);
  const { schema } = setting;
  if (schema.enum) {
    return t`One of ${schema.enum.join(", ")}; default ${defaultText}.`;
  }
  if (schema.type === "boolean") {
    return setting.default ? t`On by default.` : t`Off by default.`;
  }
  if (schema.type === "array") {
    const items = schema.items ?? {};
    const each =
      items.minimum !== undefined && items.maximum !== undefined
        ? t` Each from ${items.minimum} to ${items.maximum}.`
        : "";
    return t`From ${schema.minItems ?? 0} to ${schema.maxItems ?? "any"} values, separated by commas; default ${defaultText}.${each}`;
  }
  if (schema.minimum !== undefined && schema.maximum !== undefined) {
    return t`From ${schema.minimum} to ${schema.maximum}${unit}; default ${defaultText}.`;
  }
  return t`Default ${defaultText}.`;
}

function ValueControl({
  id,
  hintId,
  setting,
  value,
  isInvalid,
  onChange,
}: {
  id: string;
  hintId: string;
  setting: Setting;
  value: string | boolean;
  isInvalid: boolean;
  onChange: (value: string | boolean) => void;
}) {
  if (typeof value === "boolean") {
    return <Switch checked={value} onCheckedChange={onChange} label={setting.label} disabled={setting.isReadOnly} />;
  }
  if (setting.schema.enum) {
    return (
      <Select
        id={id}
        aria-describedby={hintId}
        value={value}
        disabled={setting.isReadOnly}
        onChange={(event) => onChange(event.target.value)}
      >
        {setting.schema.enum.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </Select>
    );
  }
  const inputMode = INPUT_MODES[setting.schema.type ?? ""];
  return (
    <Input
      id={id}
      aria-describedby={hintId}
      aria-invalid={isInvalid || undefined}
      type={inputMode ? "number" : "text"}
      inputMode={inputMode}
      step={setting.schema.type === "number" ? "any" : undefined}
      min={setting.schema.minimum}
      max={setting.schema.maximum}
      autoComplete="off"
      spellCheck={false}
      readOnly={setting.isReadOnly}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function SettingControl({
  id,
  setting,
  value,
  isInvalid,
  onChange,
}: {
  id: string;
  setting: Setting;
  value: string | boolean;
  isInvalid: boolean;
  onChange: (value: string | boolean) => void;
}) {
  const hintId = `${id}-hint`;
  const range = useRangeHint(setting);
  return (
    <div className="grid gap-x-6 gap-y-2 border-t py-4 first:border-t-0 first:pt-0 sm:grid-cols-[minmax(0,1fr)_14rem] sm:items-center">
      <div className="min-w-0">
        {typeof value === "boolean" ? (
          <p className="font-medium text-sm">{setting.label}</p>
        ) : (
          <label htmlFor={id} className="font-medium text-sm">
            {setting.label}
          </label>
        )}
        <p id={hintId} className="text-muted-foreground text-xs">
          <code translate="no" className="font-mono">
            {setting.name}
          </code>{" "}
          {range}
        </p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {setting.isReadOnly && (
            <Badge>
              <Trans>Set by the installer</Trans>
            </Badge>
          )}
          {setting.isPlanControlled && (
            <Badge>
              <Trans>Limited by the plan in cloud</Trans>
            </Badge>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 sm:justify-end">
        <ValueControl
          id={id}
          hintId={hintId}
          setting={setting}
          value={value}
          isInvalid={isInvalid}
          onChange={onChange}
        />
      </div>
    </div>
  );
}

function failedSetting(error: unknown): string | null {
  const setting = error instanceof ApiError ? error.problem.setting : undefined;
  return typeof setting === "string" ? setting : null;
}

export function SettingsForm({
  id,
  label,
  settings,
  onSave,
  isSaving,
  error,
  isSaved,
  isEditable = true,
}: {
  id: string;
  label: string;
  settings: readonly Setting[];
  onSave: (changes: SettingChange[]) => void;
  isSaving: boolean;
  error: unknown;
  isSaved: boolean;
  isEditable?: boolean;
}) {
  const prefix = useId();
  const [draft, setDraft] = useState<Draft>({});
  const groups = new Map<string, Setting[]>();
  for (const setting of settings) {
    groups.set(setting.group, [...(groups.get(setting.group) ?? []), setting]);
  }
  const edited = settings.flatMap((setting) => {
    const value = draft[setting.name];
    return value === undefined || value === draftOf(setting) ? [] : [{ setting, parsed: parsedDraft(setting, value) }];
  });
  const invalid = new Set(edited.filter(({ parsed }) => parsed === null).map(({ setting }) => setting.name));
  const changes = edited.flatMap(({ setting, parsed }) =>
    parsed ? [{ name: setting.name, value: parsed.value }] : [],
  );
  const rejected = failedSetting(error);

  useEffect(() => {
    if (rejected) {
      document.getElementById(settingInputId(prefix, rejected))?.focus();
    }
  }, [rejected, prefix]);

  return (
    <FormCard
      id={id}
      label={label}
      onSubmit={(event) => {
        event.preventDefault();
        const [firstInvalid] = invalid;
        if (firstInvalid) {
          document.getElementById(settingInputId(prefix, firstInvalid))?.focus();
          return;
        }
        onSave(changes);
      }}
      actions={
        isEditable && (
          <Button type="submit" isLoading={isSaving} disabled={edited.length === 0}>
            {edited.length === 0 ? <Trans>No changes</Trans> : <Trans>Save changes ({edited.length})</Trans>}
          </Button>
        )
      }
    >
      {[...groups].map(([group, items]) => (
        <fieldset key={group} disabled={!isEditable} className="flex flex-col">
          <legend className="mb-2 font-semibold text-base">{group}</legend>
          {items.map((setting) => (
            <SettingControl
              key={setting.name}
              id={settingInputId(prefix, setting.name)}
              setting={setting}
              value={draft[setting.name] ?? draftOf(setting)}
              isInvalid={invalid.has(setting.name) || rejected === setting.name}
              onChange={(value) => setDraft((current) => ({ ...current, [setting.name]: value }))}
            />
          ))}
        </fieldset>
      ))}
      {invalid.size > 0 && (
        <Notice tone="warning">
          <Trans>Enter a value inside the range of each highlighted setting.</Trans>
        </Notice>
      )}
      {isSaved && changes.length === 0 && invalid.size === 0 && (
        <Notice>
          <Trans>Saved. The new values apply to the next request.</Trans>
        </Notice>
      )}
      <FormError error={error} />
    </FormCard>
  );
}
