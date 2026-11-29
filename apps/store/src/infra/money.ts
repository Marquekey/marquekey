import { i18n } from "@lingui/core";

export function formatMoney(amount: number, currency: string): string {
  const code = currency.toUpperCase();
  const digits = new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions()
    .maximumFractionDigits;
  return new Intl.NumberFormat(i18n.locale, { style: "currency", currency: code }).format(amount / 10 ** (digits ?? 2));
}
