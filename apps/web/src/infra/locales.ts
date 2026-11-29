import type { Messages } from "@lingui/core";
import {
  activateLocale,
  applyUserLocale,
  cookieLocale,
  effectiveLocale,
  sendLocaleWithEveryRequest,
} from "@marquekey/i18n/browser";
import { queryOptions } from "@tanstack/react-query";
import { api } from "./api.ts";

const loaders = import.meta.glob<{ messages: Messages }>("../../../../packages/i18n/locales/*/ui.mjs");

export async function startLocale() {
  await activateLocale("ui", effectiveLocale(cookieLocale(), navigator.language), loaders);
  sendLocaleWithEveryRequest();
}

export function applyLocaleOf(userLocale: string | null, instanceDefault: string) {
  return applyUserLocale(userLocale ?? cookieLocale(), instanceDefault, loaders);
}

export const localesQuery = queryOptions({
  queryKey: ["locales"],
  queryFn: () => api<{ default: string; available: { code: string; name: string }[] }>("GET", "/v1/locales"),
  staleTime: 3_600_000,
});
