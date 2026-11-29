import type { SdkMessageLocale, SdkMessages } from "./types.ts";

export const BRANDED_DEFAULTS: Readonly<Record<SdkMessageLocale, SdkMessages>> = {
  en: {
    "sdk.grace": "Your license expired on {date} and keeps working until {graceUntil}. Renew it at {renewUrl}.",
    "sdk.unlicensed": "This copy has no license. Activate a license key or get one at {storeUrl}.",
  },
  es: {
    "sdk.grace": "Tu licencia venció el {date} y sigue funcionando hasta el {graceUntil}. Renuévala en {renewUrl}.",
    "sdk.unlicensed": "Esta copia no tiene licencia. Activa una license key u obtén una en {storeUrl}.",
  },
  "pt-BR": {
    "sdk.grace": "Sua licença venceu em {date} e continua funcionando até {graceUntil}. Renove em {renewUrl}.",
    "sdk.unlicensed": "Esta cópia não tem licença. Ative uma license key ou obtenha uma em {storeUrl}.",
  },
};

export const BRANDED_MESSAGE_CODES: Readonly<Record<string, string>> = {
  "sdk.expired": "license_expired",
  "sdk.featureNotLicensed": "feature_not_licensed",
  "sdk.instanceLimitReached": "instance_limit_reached",
};
