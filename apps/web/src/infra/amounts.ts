import { parseMoney } from "@marquekey/platform/money";

export function parseCount(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function isCountInvalid(text: string): boolean {
  return text.trim() !== "" && parseCount(text) === null;
}

export function isAmountInvalid(text: string, currency: string): boolean {
  return text.trim() !== "" && parseMoney(text, currency) === null;
}

export function optionalAmount(text: string, currency: string): number | null {
  return text.trim() === "" ? null : parseMoney(text, currency);
}

export function optionalCount(text: string): number | null {
  return text.trim() === "" ? null : parseCount(text);
}

const NO_CODES: ReadonlySet<string> = new Set();

export function parseLimitValues(
  values: Readonly<Record<string, string>>,
  excluded: ReadonlySet<string> = NO_CODES,
): Record<string, number> {
  const parsed: Record<string, number> = {};
  for (const [code, text] of Object.entries(values)) {
    const value = excluded.has(code) ? null : parseCount(text);
    if (value !== null) {
      parsed[code] = value;
    }
  }
  return parsed;
}

export function invalidLimitCodes(
  values: Readonly<Record<string, string>>,
  excluded: ReadonlySet<string> = NO_CODES,
): string[] {
  return Object.entries(values)
    .filter(([code, text]) => !excluded.has(code) && parseCount(text) === null)
    .map(([code]) => code);
}

export function parseDays(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isDaysInvalid(text: string): boolean {
  return text.trim() !== "" && parseDays(text) === null;
}
