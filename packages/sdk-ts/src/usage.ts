import { FORMAT_LIMITS } from "@marquekey/format/verify";

const USAGE_KEY = /^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$/;

function isUsageKey(key: string): boolean {
  return key.length <= FORMAT_LIMITS.keyBytes && USAGE_KEY.test(key);
}

function isUsageValue(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function withUsage(usage: Readonly<Record<string, number>>, counters: object): Record<string, number> {
  const next: Record<string, number> = { ...usage };
  for (const [key, value] of Object.entries(counters)) {
    const isRoom = Object.hasOwn(next, key) || Object.keys(next).length < FORMAT_LIMITS.usage;
    if (isUsageKey(key) && isUsageValue(value) && isRoom) {
      next[key] = value;
    }
  }
  return next;
}
