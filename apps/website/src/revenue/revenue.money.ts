import { type LocaleCode, localeByCode } from "../infra/i18n.ts";

export function money(amount: number, locale: LocaleCode = "en"): string {
  const format = new Intl.NumberFormat(localeByCode(locale).numbers, { style: "currency", currency: "USD" });
  const text = format.format(amount).replace(/\u00a0/g, " ");
  return amount === 0 ? text : `+ ${text}`;
}
