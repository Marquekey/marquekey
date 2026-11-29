export const SDK_MESSAGE_LOCALES = ["en", "es", "pt-BR"] as const;
export type SdkMessageLocale = (typeof SDK_MESSAGE_LOCALES)[number];
export type SdkMessageParams = Readonly<Record<string, string | number>>;
export type SdkMessages = Readonly<Record<string, string>>;
