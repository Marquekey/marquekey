import { BRANDED_DEFAULTS, BRANDED_MESSAGE_CODES } from "./branded.ts";
import { SDK_MESSAGES } from "./catalog.ts";
import { fillPlaceholders as fill, matchLocale } from "./text.ts";
import { SDK_MESSAGE_LOCALES, type SdkMessageLocale, type SdkMessageParams } from "./types.ts";

export type { SdkMessageLocale, SdkMessageParams };
export { SDK_MESSAGE_LOCALES };

const DEFAULT_LOCALE: SdkMessageLocale = "en";
const SERVER_STATUS_MESSAGE_KEYS: Readonly<Record<string, string>> = {
  license_suspended: "server_status.suspended",
  license_ended: "server_status.ended",
  license_revoked: "server_status.revoked",
};

function resolveLocale(requested: string | undefined): SdkMessageLocale {
  return matchLocale(requested) ?? DEFAULT_LOCALE;
}

export function sdkMessage(code: string, locale?: string, params: SdkMessageParams = {}): string | undefined {
  const template = SDK_MESSAGES[resolveLocale(locale)][SERVER_STATUS_MESSAGE_KEYS[code] ?? code];
  return template === undefined ? undefined : fill(template, params);
}

export type BrandedTexts = Readonly<Record<string, string>>;

export function brandedMessage(
  key: string,
  options: { texts?: BrandedTexts | null; locale?: string; params?: SdkMessageParams } = {},
): string | undefined {
  const params = options.params ?? {};
  const override = options.texts?.[key];
  if (override !== undefined && override.trim() !== "") {
    return fill(override, params);
  }
  const code = BRANDED_MESSAGE_CODES[key];
  if (code !== undefined) {
    return sdkMessage(code, options.locale, params);
  }
  const template = BRANDED_DEFAULTS[resolveLocale(options.locale)][key];
  return template === undefined ? undefined : fill(template, params);
}
