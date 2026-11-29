const DEFAULT_DIGITS = 2;

export function currencyDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency: currency.trim().toUpperCase() }).resolvedOptions()
        .maximumFractionDigits ?? DEFAULT_DIGITS
    );
  } catch {
    return DEFAULT_DIGITS;
  }
}

export function currencyStep(currency: string): number {
  return currencyDigits(currency) === 3 ? 10 : 1;
}

export function formatMoney(amount: number, currency: string, locale: string): string {
  const code = currency.trim().toUpperCase();
  const digits = currencyDigits(code);
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency: code }).format(amount / 10 ** digits);
  } catch {
    return `${code} ${(amount / 10 ** digits).toFixed(digits)}`;
  }
}

export function parseMoney(text: string, currency: string): number | null {
  const value = text.trim();
  if (!/^\d+([.,]\d+)?$/.test(value)) {
    return null;
  }
  const [whole = "", fraction = ""] = value.split(/[.,]/);
  const digits = currencyDigits(currency);
  if (fraction.length > digits) {
    return null;
  }
  const minor = Number(whole + fraction.padEnd(digits, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
}

export function toDecimalString(amount: number | null, currency: string): string {
  if (amount === null) {
    return "";
  }
  const digits = currencyDigits(currency);
  if (digits === 0) {
    return String(amount);
  }
  const text = String(amount).padStart(digits + 1, "0");
  const whole = text.slice(0, -digits);
  const fraction = text.slice(-digits).replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}
