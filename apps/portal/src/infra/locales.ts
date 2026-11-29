import type { Messages } from "@lingui/core";
import { activateLocale, cookieLocale, effectiveLocale, sendLocaleWithEveryRequest } from "@marquekey/i18n/browser";

const loaders = import.meta.glob<{ messages: Messages }>("../../../../packages/i18n/locales/*/portal.mjs");

export async function startLocale() {
  await activateLocale("portal", effectiveLocale(cookieLocale(), navigator.language), loaders);
  sendLocaleWithEveryRequest();
}
