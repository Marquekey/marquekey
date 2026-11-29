import { type I18n, type Messages, setupI18n } from "@lingui/core";
import { LOCALE_CODES, type Locale, parseAcceptLanguage, resolveLocale, SOURCE_LOCALE } from "./i18n.locales.ts";
import { type ApiMessage, compileMessage } from "./i18n.messages.ts";

export type MessageValues = Record<string, unknown>;

function messagesOf(module: unknown, locale: Locale): Messages {
  const messages = (module as { messages?: unknown } | null)?.messages;
  if (typeof messages !== "object" || messages === null) {
    throw new Error(`the api catalog of ${locale} has no messages`);
  }
  return messages as Messages;
}

async function loadCatalogs(): Promise<Map<Locale, I18n>> {
  const instances = new Map<Locale, I18n>();
  for (const locale of LOCALE_CODES) {
    const messages = messagesOf(await import(`../locales/${locale}/api.mjs`), locale);
    instances.set(locale, setupI18n({ locale, messages: { [locale]: messages } }));
  }
  return instances;
}

const catalogs = await loadCatalogs().catch((error: unknown) => {
  throw new Error(
    `the API catalogs are not compiled; run \`bun run --filter @marquekey/i18n compile\` (${String(error)})`,
  );
});

const source = setupI18n({ locale: SOURCE_LOCALE, messages: { [SOURCE_LOCALE]: {} } });
source.setMessagesCompiler(compileMessage);

export function renderSource(message: ApiMessage, values: MessageValues = {}): string {
  return source._(message.id, values, { message: message.message });
}

export function translate(locale: Locale, message: ApiMessage, values: MessageValues = {}): string {
  const i18n = catalogs.get(locale);
  if (!i18n || !(message.id in i18n.messages)) {
    return renderSource(message, values);
  }
  return i18n._(message.id, values);
}

export function translateId(locale: Locale, id: string): string | null {
  const i18n = catalogs.get(locale);
  return i18n && id in i18n.messages ? i18n._(id) : null;
}

export function requestLocale(acceptLanguage: string | null | undefined): Locale {
  for (const candidate of parseAcceptLanguage(acceptLanguage)) {
    const locale = resolveLocale(candidate);
    if (locale) {
      return locale;
    }
  }
  return SOURCE_LOCALE;
}
