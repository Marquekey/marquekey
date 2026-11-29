import { en } from "./en.ts";
import { es } from "./es.ts";
import { ptBR } from "./pt-BR.ts";
import type { SdkMessageLocale, SdkMessages } from "./types.ts";

export const SDK_MESSAGES: Readonly<Record<SdkMessageLocale, SdkMessages>> = { en, es, "pt-BR": ptBR };
