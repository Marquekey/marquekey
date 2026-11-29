import { LOCALES, type Locale } from "./primitives.ts";

export interface TextLocale {
  code: Locale;
  name: string;
  dir: "ltr" | "rtl";
}

const NAMES: Record<Locale, { name: string; dir: "ltr" | "rtl" }> = {
  en: { name: "English", dir: "ltr" },
  es: { name: "Español", dir: "ltr" },
  "pt-BR": { name: "Português (Brasil)", dir: "ltr" },
  de: { name: "Deutsch", dir: "ltr" },
  hi: { name: "हिन्दी", dir: "ltr" },
  ar: { name: "العربية", dir: "rtl" },
};

export const TEXT_LOCALES: readonly TextLocale[] = LOCALES.map((code) => ({ code, ...NAMES[code] }));

export const TEXT_LANGUAGE_KEY_MAX = 35;

export function knownTextLocale(key: string): TextLocale | undefined {
  return TEXT_LOCALES.find((locale) => locale.code === key);
}
