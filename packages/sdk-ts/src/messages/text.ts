import { SDK_MESSAGE_LOCALES, type SdkMessageLocale, type SdkMessageParams } from "./types.ts";

const PLACEHOLDER = /\{(\w+)\}/g;

export function fillPlaceholders(template: string, params: SdkMessageParams): string {
  return template.replace(PLACEHOLDER, (placeholder, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  );
}

export function matchLocale(tag: string | undefined): SdkMessageLocale | null {
  const requested = (tag ?? "").replace("_", "-").toLowerCase();
  const language = requested.split("-")[0];
  const exact = SDK_MESSAGE_LOCALES.find((locale) => locale.toLowerCase() === requested);
  return exact ?? SDK_MESSAGE_LOCALES.find((locale) => locale.toLowerCase().split("-")[0] === language) ?? null;
}
