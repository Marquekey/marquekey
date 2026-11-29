export const locales = [
  { code: "en", htmlLang: "en", ogLocale: "en_US", path: undefined, name: "English", short: "EN", numbers: "en-US" },
  { code: "es", htmlLang: "es", ogLocale: "es_ES", path: "es", name: "Español", short: "ES", numbers: "es-US" },
  {
    code: "pt-BR",
    htmlLang: "pt-BR",
    ogLocale: "pt_BR",
    path: "pt-br",
    name: "Português (Brasil)",
    short: "PT",
    numbers: "pt-BR",
  },
] as const;

export type SiteLocale = (typeof locales)[number];
export type LocaleCode = SiteLocale["code"];

export const defaultLocale: SiteLocale = locales[0];

export type Widen<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T extends null
        ? null
        : { [K in keyof T]: Widen<T[K]> };

export type LocalizedCopy<T> = Record<LocaleCode, T>;

export function localeByCode(code: LocaleCode): SiteLocale {
  return locales.find((locale) => locale.code === code) ?? defaultLocale;
}

export function localeFromPath(pathname: string): LocaleCode {
  const first = (pathname.split("/").find((part) => part !== "") ?? "").replace(/\.html$/, "");
  return (
    locales.find((locale) => locale.path !== undefined && locale.path === first.toLowerCase())?.code ??
    defaultLocale.code
  );
}

export function localeOf(url: URL): LocaleCode {
  return localeFromPath(url.pathname);
}

export function localeFromHtml(): LocaleCode {
  const lang = document.documentElement.lang;
  return locales.find((locale) => locale.htmlLang === lang)?.code ?? defaultLocale.code;
}

export function localePath(code: LocaleCode, route = ""): string {
  const prefix = localeByCode(code).path;
  const tail = route.replace(/^\/+|\/+$/g, "");
  if (prefix === undefined) {
    return `/${tail}`;
  }
  return tail === "" ? `/${prefix}` : `/${prefix}/${tail}`;
}

export type Alternate = { hreflang: string; code: LocaleCode; path: string; name: string; short: string };

export function alternates(
  route: string,
  available: readonly LocaleCode[] = locales.map((locale) => locale.code),
): Alternate[] {
  return locales
    .filter((locale) => available.includes(locale.code))
    .map((locale) => ({
      hreflang: locale.htmlLang,
      code: locale.code,
      path: localePath(locale.code, route),
      name: locale.name,
      short: locale.short,
    }));
}
