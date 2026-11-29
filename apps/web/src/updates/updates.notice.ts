import type { AvailableUpdate } from "./updates.queries.ts";

export type UpdateNoticeStorage = Pick<Storage, "getItem" | "setItem">;

const DISMISSED_KEY = "update-notice-dismissed";

export function canDismissUpdate(update: Pick<AvailableUpdate, "priority">): boolean {
  return update.priority === "standard";
}

export function isUpdateDismissed(storage: UpdateNoticeStorage | null, update: AvailableUpdate): boolean {
  if (!canDismissUpdate(update) || !storage) {
    return false;
  }
  try {
    return storage.getItem(DISMISSED_KEY) === update.version;
  } catch {
    return false;
  }
}

export function dismissUpdate(storage: UpdateNoticeStorage | null, update: AvailableUpdate): boolean {
  if (!canDismissUpdate(update) || !storage) {
    return false;
  }
  try {
    storage.setItem(DISMISSED_KEY, update.version);
    return true;
  } catch {
    return false;
  }
}

export function updateNoticeStorage(): UpdateNoticeStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
