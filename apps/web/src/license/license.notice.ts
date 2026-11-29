import type { CapabilityStatuses } from "../capabilities/capabilities.queries.ts";

export type LicenseNotice = NonNullable<CapabilityStatuses["notice"]>;
export type NoticeStorage = Pick<Storage, "getItem" | "setItem">;

const DISMISSED_KEY = "license-notice-dismissed";
const DAY_MS = 86_400_000;

export function daysLeft(notice: LicenseNotice, now: Date): number {
  return Math.max(0, Math.ceil((Date.parse(notice.endsAt) - now.getTime()) / DAY_MS));
}

export function canDismiss(notice: LicenseNotice): boolean {
  return notice.kind === "expiring";
}

function dayOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function isNoticeDismissed(storage: NoticeStorage | null, notice: LicenseNotice, now: Date): boolean {
  if (!canDismiss(notice) || !storage) {
    return false;
  }
  try {
    const stored: unknown = JSON.parse(storage.getItem(DISMISSED_KEY) ?? "null");
    if (typeof stored !== "object" || stored === null) {
      return false;
    }
    return "endsAt" in stored && "day" in stored && stored.endsAt === notice.endsAt && stored.day === dayOf(now);
  } catch {
    return false;
  }
}

export function dismissNotice(storage: NoticeStorage | null, notice: LicenseNotice, now: Date): boolean {
  if (!canDismiss(notice) || !storage) {
    return false;
  }
  try {
    storage.setItem(DISMISSED_KEY, JSON.stringify({ endsAt: notice.endsAt, day: dayOf(now) }));
    return true;
  } catch {
    return false;
  }
}

export function browserStorage(): NoticeStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
