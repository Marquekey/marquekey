export const LOCALES = [
  { code: "en", name: "English" },
  { code: "es", name: "Español" },
  { code: "pt-BR", name: "Português (Brasil)" },
] as const;

export type Locale = (typeof LOCALES)[number]["code"];

export const LOCALE_CODES = LOCALES.map((locale) => locale.code) as [Locale, ...Locale[]];

const MAX_ACCEPT_LANGUAGE_ENTRIES = 20;

export const SOURCE_LOCALE: Locale = "en";

export function normalizeLocale(code: string): string {
  const [language = "", ...rest] = code.trim().split(/[-_]/);
  const parts = rest.map((part) =>
    part.length === 4 ? part[0]?.toUpperCase() + part.slice(1).toLowerCase() : part.toUpperCase(),
  );
  return [language.toLowerCase(), ...parts].filter(Boolean).join("-");
}

export function resolveLocale<A extends string = Locale>(
  requested: string | null | undefined,
  available: readonly A[] = LOCALE_CODES as unknown as readonly A[],
): A | null {
  if (!requested) {
    return null;
  }
  const normalized = normalizeLocale(requested);
  const exact = available.find((code) => code === normalized);
  if (exact) {
    return exact;
  }
  const language = normalized.split("-")[0];
  return (
    available.find((code) => code === language) ?? available.find((code) => code.startsWith(`${language}-`)) ?? null
  );
}

export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) {
    return [];
  }
  const entries = header
    .split(",")
    .slice(0, MAX_ACCEPT_LANGUAGE_ENTRIES)
    .map((entry, index) => {
      const [tag = "", ...params] = entry.trim().split(";");
      const quality = params
        .map((param) => param.trim())
        .find((param) => param.startsWith("q="))
        ?.slice(2);
      const q = quality === undefined ? 1 : Number(quality);
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((entry) => entry.tag !== "" && entry.tag !== "*" && entry.q > 0 && /^[A-Za-z0-9-]+$/.test(entry.tag));
  entries.sort((a, b) => b.q - a.q || a.index - b.index);
  return entries.map((entry) => entry.tag);
}

export function isLocaleAvailable(code: string): code is Locale {
  return LOCALE_CODES.some((locale) => locale === code);
}
