import type { Messages } from "@lingui/core";
import { activateLocale, cookieLocale, effectiveLocale, sendLocaleWithEveryRequest } from "@marquekey/i18n/browser";

const loaders = import.meta.glob<{ messages: Messages }>("../../../../packages/i18n/locales/*/store.mjs");

export async function startLocale() {
  await activateLocale("store", effectiveLocale(cookieLocale(), navigator.language), loaders);
  sendLocaleWithEveryRequest();
}
