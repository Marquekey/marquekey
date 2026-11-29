export const SECONDS = { minute: 60, hour: 3_600, day: 86_400 } as const;

export const ACTIVITY_RESOLUTION_SECONDS = SECONDS.minute;

export const TOTP_PERIOD_SECONDS = 30;

export function addSeconds(at: Date, seconds: number): Date {
  return new Date(at.getTime() + seconds * 1000);
}

export function addMinutes(at: Date, minutes: number): Date {
  return addSeconds(at, minutes * SECONDS.minute);
}

export function addHours(at: Date, hours: number): Date {
  return addSeconds(at, hours * SECONDS.hour);
}

export function addDays(at: Date, days: number): Date {
  return addSeconds(at, days * SECONDS.day);
}

export function secondsBefore(at: Date, seconds: number): Date {
  return addSeconds(at, -seconds);
}

export function daysBefore(at: Date, days: number): Date {
  return addDays(at, -days);
}

export function monthsBefore(at: Date, months: number): Date {
  const result = new Date(at);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export function startOfUtcDay(at: Date): Date {
  const result = new Date(at);
  result.setUTCHours(0, 0, 0, 0);
  return result;
}

export function startOfUtcMonth(at: Date, monthsAhead = 0): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + monthsAhead, 1));
}

export function daysUntil(at: Date, now: Date): number {
  return Math.ceil((at.getTime() - now.getTime()) / (SECONDS.day * 1000));
}

export function secondsSince(at: Date, now: Date): number {
  return (now.getTime() - at.getTime()) / 1000;
}

export function totpStep(at: Date): number {
  return Math.floor(at.getTime() / (TOTP_PERIOD_SECONDS * 1000));
}

export function numericDate(at: Date): number {
  return Math.floor(at.getTime() / 1000);
}

export function fromNumericDate(value: number): Date {
  return new Date(value * 1000);
}
