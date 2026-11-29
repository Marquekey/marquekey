import type { Messages } from "@lingui/core";
import type { Locale } from "@marquekey/i18n";
import { activateLocale } from "@marquekey/i18n/browser";

const loaders = import.meta.glob<{ messages: Messages }>("../../../../packages/i18n/locales/*/docs.mjs");

export function startLocale(locale: Locale) {
  return activateLocale("docs", locale, loaders);
}
