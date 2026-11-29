import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { type LucideIcon, Monitor, Moon, Sun } from "lucide-react";
import { useId, useState } from "react";
import { cn } from "./class-names.ts";

const PREFERENCE_KEY = "colorSchemePreference";

const OPTIONS: readonly { value: "system" | "light" | "dark"; label: MessageDescriptor; icon: LucideIcon }[] = [
  { value: "system", label: msg`System`, icon: Monitor },
  { value: "light", label: msg`Light`, icon: Sun },
  { value: "dark", label: msg`Dark`, icon: Moon },
];

type Preference = (typeof OPTIONS)[number]["value"];

function readPreference(): Preference {
  try {
    const stored = window.localStorage.getItem(PREFERENCE_KEY);
    return OPTIONS.find((option) => option.value === stored)?.value ?? "system";
  } catch {
    return "system";
  }
}

function applyPreference(preference: Preference) {
  const isDark =
    preference === "dark" || (preference === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-color-scheme", isDark ? "dark" : "light");
}

export function applyStoredColorScheme() {
  applyPreference(readPreference());
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (readPreference() === "system") {
      applyPreference("system");
    }
  });
}

export function ColorSchemeToggle({ className }: { className?: string }) {
  const { i18n } = useLingui();
  const name = useId();
  const [preference, setPreference] = useState<Preference>(readPreference);

  return (
    <fieldset
      className={cn("inline-flex min-w-0 gap-0.5 rounded-full border border-input bg-muted/50 p-0.5", className)}
    >
      <legend className="sr-only">
        <Trans>Color mode</Trans>
      </legend>
      {OPTIONS.map((option) => (
        <label
          key={option.value}
          className={cn(
            "relative flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:text-foreground pointer-coarse:size-11 [&_svg]:size-3.5",
            "has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-1 has-focus-visible:ring-offset-background",
            preference === option.value && "bg-card text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.08)]",
          )}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={preference === option.value}
            onChange={() => {
              setPreference(option.value);
              try {
                window.localStorage.setItem(PREFERENCE_KEY, option.value);
              } catch {}
              applyPreference(option.value);
            }}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
          <option.icon aria-hidden="true" />
          <span className="sr-only">{i18n._(option.label)}</span>
        </label>
      ))}
    </fieldset>
  );
}
