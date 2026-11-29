import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";

const BYTE_UNITS = ["KiB", "MiB", "GiB", "TiB"];
const UNKNOWN = msg`unknown`;
const UNLIMITED = msg`unlimited`;
const NEVER = msg`never`;

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(i18n.locale, options).format(value);
}

export function formatDateTime(value: string | number | Date, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(i18n.locale, options ?? { dateStyle: "short", timeStyle: "short" }).format(
    new Date(value),
  );
}

export function formatDate(value: string | number | Date, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(i18n.locale, options ?? { dateStyle: "medium" }).format(new Date(value));
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) {
    return i18n._(UNKNOWN);
  }
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) {
    return plural(Math.round(value), { one: "# byte", other: "# bytes" });
  }
  return `${formatNumber(value, { maximumFractionDigits: 1 })} ${BYTE_UNITS[unit - 1]}`;
}

export function formatMegabytes(megabytes: number): string {
  return formatBytes(megabytes * 1024 * 1024);
}

export function limitText(value: number | null | undefined): string {
  return value === null || value === undefined ? i18n._(UNLIMITED) : formatNumber(value);
}

export function formatTime(value: string | null | undefined): string {
  return value ? formatDateTime(value) : "-";
}

export function formatTimeOrNever(value: string | null | undefined): string {
  return value ? formatDateTime(value) : i18n._(NEVER);
}

export function formatDateOrNever(value: string | null | undefined): string {
  return value ? formatDate(value) : i18n._(NEVER);
}

const AGO_UNITS: [number, Intl.RelativeTimeFormatUnit][] = [
  [86_400_000, "day"],
  [3_600_000, "hour"],
  [60_000, "minute"],
];

export function timeAgo(iso: string, now = Date.now()): string {
  const elapsed = Math.max(0, now - new Date(iso).getTime());
  const format = new Intl.RelativeTimeFormat(i18n.locale, { numeric: "auto" });
  for (const [size, unit] of AGO_UNITS) {
    const count = Math.floor(elapsed / size);
    if (count >= 1) {
      return format.format(-count, unit);
    }
  }
  return format.format(0, "second");
}
