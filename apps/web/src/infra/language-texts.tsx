import { useLingui } from "@lingui/react/macro";
import { knownTextLocale, TEXT_LANGUAGE_KEY_MAX, TEXT_LOCALES } from "@marquekey/contracts/text-locales";
import { Button } from "@marquekey/ui/button.tsx";
import { Input } from "@marquekey/ui/form.tsx";
import { Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

export type LanguageTexts = Partial<Record<string, string>>;

export function cleanLanguageTexts(values: LanguageTexts): Record<string, string> {
  const entries: [string, string][] = [];
  for (const [key, text] of Object.entries(values)) {
    const value = text?.trim();
    if (value) {
      entries.push([key, value]);
    }
  }
  return Object.fromEntries(entries);
}

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function normalizeLanguageKey(raw: string): string {
  const key = raw.trim();
  const known = TEXT_LOCALES.find((locale) => locale.code.toLowerCase() === key.toLowerCase());
  return known ? known.code : key;
}

export function languageKeysOf(values: LanguageTexts): string[] {
  const unknown = Object.keys(values).filter((key) => !knownTextLocale(key));
  return [...TEXT_LOCALES.map((locale) => locale.code), ...unknown];
}

export function useLanguageLabel() {
  const { t } = useLingui();
  return (key: string) => {
    const known = knownTextLocale(key);
    return known
      ? { name: known.name, dir: known.dir, known: true }
      : { name: t`Unknown language (${key})`, dir: "auto" as const, known: false };
  };
}

export function AddLanguage({
  taken,
  onAdd,
  id,
}: {
  taken: readonly string[];
  onAdd: (key: string) => void;
  id?: string;
}) {
  const { t } = useLingui();
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const problemId = `${inputId}-problem`;
  const [key, setKey] = useState("");
  const normalized = normalizeLanguageKey(key);
  const isTaken = taken.some((existing) => existing.toLowerCase() === normalized.toLowerCase());
  let problem: string | null = null;
  if (RESERVED_KEYS.has(normalized.toLowerCase())) {
    problem = t`This key is reserved. Use a language code such as fr or x-klingon.`;
  } else if (normalized !== "" && isTaken) {
    problem = t`Already added`;
  }
  const add = () => {
    if (normalized && !problem) {
      onAdd(normalized);
      setKey("");
    }
  };
  return (
    <div className="flex items-start gap-2">
      <div className="flex flex-col gap-1">
        <label htmlFor={inputId} className="text-muted-foreground text-xs">
          {t`Another language`}
        </label>
        <Input
          id={inputId}
          maxLength={TEXT_LANGUAGE_KEY_MAX}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={t`fr, x-klingon…`}
          value={key}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? problemId : undefined}
          onChange={(event) => setKey(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <p id={problemId} role="status" className="min-h-4 text-destructive text-xs">
          {problem}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="md"
        className="mt-5"
        disabled={normalized === "" || problem !== null}
        onClick={add}
      >
        <Plus aria-hidden="true" />
        {t`Add language`}
      </Button>
    </div>
  );
}

export function LanguageTextFields({
  legend,
  values,
  onChange,
  maxLength,
  hint,
}: {
  legend: string;
  values: LanguageTexts;
  onChange: (next: LanguageTexts) => void;
  maxLength: number;
  hint?: string;
}) {
  const { t } = useLingui();
  const base = useId();
  const label = useLanguageLabel();
  const keys = languageKeysOf(values);
  const addId = `${base}-add`;
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    if (focusKey.current && keys.includes(focusKey.current)) {
      document.getElementById(`${base}-${keys.indexOf(focusKey.current)}`)?.focus();
    }
    focusKey.current = null;
  }, [keys, base]);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-medium text-sm">{legend}</legend>
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      <div className="grid gap-3 sm:grid-cols-3">
        {keys.map((key, index) => {
          const { name, dir, known } = label(key);
          const id = `${base}-${index}`;
          return (
            <div key={key} className="flex flex-col gap-1">
              <label htmlFor={id} className="text-muted-foreground text-xs" translate={known ? "no" : undefined}>
                {name}
              </label>
              <div className="flex items-center gap-1">
                <Input
                  id={id}
                  maxLength={maxLength}
                  autoComplete="off"
                  dir={dir}
                  value={values[key] ?? ""}
                  onChange={(event) => onChange({ ...values, [key]: event.target.value })}
                />
                {!known && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t`Remove ${key}`}
                    onClick={() => {
                      const { [key]: _removed, ...rest } = values;
                      onChange(rest);
                      document.getElementById(addId)?.focus();
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <AddLanguage
        id={addId}
        taken={keys}
        onAdd={(key) => {
          focusKey.current = key;
          onChange({ ...values, [key]: "" });
        }}
      />
    </fieldset>
  );
}
