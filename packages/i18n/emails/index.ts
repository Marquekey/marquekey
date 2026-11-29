import type { Locale } from "../src/index.ts";
import type { EmailDefaults } from "./emails.catalog.ts";
import { EMAILS_EN } from "./emails.en.ts";
import { EMAILS_ES } from "./emails.es.ts";
import { EMAILS_PT_BR } from "./emails.pt-BR.ts";

export * from "./emails.catalog.ts";

export const EMAIL_DEFAULTS: Record<Locale, EmailDefaults> = {
  en: EMAILS_EN,
  es: EMAILS_ES,
  "pt-BR": EMAILS_PT_BR,
};
