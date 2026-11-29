import { useLingui } from "@lingui/react";
import type { Locale } from "@marquekey/i18n";
import { effectiveLocale } from "@marquekey/i18n/browser";
import { startLocale } from "../infra/locales.ts";

const STORAGE_KEY = "docs.locale";

export function readDocsLocale() {
  try {
    return effectiveLocale(localStorage.getItem(STORAGE_KEY), navigator.language);
  } catch {
    return effectiveLocale(navigator.language);
  }
}

export function useDocsLocale() {
  const { i18n } = useLingui();
  return effectiveLocale(i18n.locale);
}

export async function changeDocsLocale(locale: Locale) {
  await startLocale(locale);
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {}
}
