import assert from "node:assert/strict";
import { test } from "node:test";
import { canDismissUpdate, dismissUpdate, isUpdateDismissed, type UpdateNoticeStorage } from "./updates.notice.ts";
import type { AvailableUpdate } from "./updates.queries.ts";

function update(overrides: Partial<AvailableUpdate>): AvailableUpdate {
  return {
    version: "0.4.0",
    notes: "",
    releasedAt: "2026-11-10T00:00:00Z",
    priority: "standard",
    minimumVersion: "0.1.0",
    ...overrides,
  };
}

function fakeStorage(): UpdateNoticeStorage {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test("only a standard release can be dismissed, and a dismissed one shows again when it becomes security or urgent", () => {
  assert.equal(canDismissUpdate(update({})), true);
  assert.equal(canDismissUpdate(update({ priority: "security" })), false);
  assert.equal(canDismissUpdate(update({ priority: "urgent" })), false);
  const storage = fakeStorage();
  assert.equal(dismissUpdate(storage, update({ priority: "security" })), false);
  assert.equal(dismissUpdate(storage, update({})), true);
  assert.equal(isUpdateDismissed(storage, update({})), true);
  assert.equal(isUpdateDismissed(storage, update({ priority: "urgent" })), false);
  assert.equal(isUpdateDismissed(storage, update({ priority: "security" })), false);
  assert.equal(isUpdateDismissed(storage, update({ version: "0.5.0" })), false);
  const broken: UpdateNoticeStorage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(isUpdateDismissed(broken, update({})), false);
  assert.equal(dismissUpdate(broken, update({})), false);
});
