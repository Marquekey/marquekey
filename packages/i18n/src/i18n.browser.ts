import { i18n } from "@lingui/core";
import { type BrowserCatalog, type CatalogLoaders, loadCatalog } from "./i18n.catalogs.ts";
import { type Locale, resolveLocale } from "./i18n.locales.ts";

export type { BrowserCatalog, CatalogLoaders } from "./i18n.catalogs.ts";

const COOKIE = "locale";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export function cookieLocale(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)locale=([A-Za-z0-9-]+)/);
  return match?.[1] ?? null;
}

export function writeLocaleCookie(locale: Locale) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not available in every browser the panel supports
  document.cookie = `${COOKIE}=${locale}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}

export function effectiveLocale(...candidates: (string | null | undefined)[]): Locale {
  for (const candidate of candidates) {
    const locale = resolveLocale(candidate);
    if (locale) {
      return locale;
    }
  }
  return "en";
}

export async function activateLocale(catalog: BrowserCatalog, locale: Locale, loaders: CatalogLoaders): Promise<void> {
  if (i18n.locale === locale && Object.keys(i18n.messages).length > 0) {
    return;
  }
  let messages = await loadCatalog(loaders, catalog, locale).catch(() => null);
  let active = locale;
  if (!messages && locale !== "en") {
    messages = await loadCatalog(loaders, catalog, "en").catch(() => null);
    active = "en";
  }
  if (!messages) {
    throw new Error("the language files of the app could not be loaded; check your connection and reload the page");
  }
  i18n.load(active, messages);
  i18n.activate(active);
  document.documentElement.lang = active;
}

export function sendLocaleWithEveryRequest() {
  const send = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin === window.location.origin && !request.headers.has("accept-language")) {
      request.headers.set("accept-language", currentLocale());
    }
    return send(request);
  };
}

export function currentLocale(): Locale {
  return effectiveLocale(i18n.locale);
}

export async function applyUserLocale(userLocale: string | null, instanceDefault: string, loaders: CatalogLoaders) {
  const locale = effectiveLocale(userLocale, instanceDefault);
  if (locale !== currentLocale()) {
    await activateLocale("ui", locale, loaders);
  }
  const active = currentLocale();
  if (cookieLocale() !== active) {
    writeLocaleCookie(active);
  }
}

export { i18n };
