import type { Messages } from "@lingui/core";
import { activateLocale, cookieLocale, effectiveLocale } from "@marquekey/i18n/browser";

const loaders = import.meta.glob<{ messages: Messages }>("../../../../../packages/i18n/locales/*/ui.mjs");

export async function startLocale() {
  await activateLocale("ui", effectiveLocale(cookieLocale(), navigator.language), loaders);
}
