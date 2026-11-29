import assert from "node:assert/strict";
import { test } from "node:test";
import { daysLeft, dismissNotice, isNoticeDismissed, type LicenseNotice } from "./license.notice.ts";

const now = new Date("2026-11-19T10:00:00Z");
const expiring: LicenseNotice = { kind: "expiring", endsAt: "2026-11-29T10:00:00Z" };
const grace: LicenseNotice = { kind: "grace", endsAt: "2026-12-02T10:00:00Z" };

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

test("the days left round up and never go below zero", () => {
  assert.equal(daysLeft(expiring, now), 10);
  assert.equal(daysLeft(grace, now), 13);
  assert.equal(daysLeft({ kind: "grace", endsAt: "2026-11-01T00:00:00Z" }, now), 0);
});

test("an expiring notice is dismissed for the day and a grace notice cannot be dismissed", () => {
  const storage = memory();
  assert.equal(isNoticeDismissed(storage, expiring, now), false);
  assert.equal(dismissNotice(storage, expiring, now), true);
  assert.equal(isNoticeDismissed(storage, expiring, now), true);
  assert.equal(isNoticeDismissed(storage, expiring, new Date("2026-11-20T10:00:00Z")), false);
  assert.equal(dismissNotice(storage, grace, now), false);
  assert.equal(isNoticeDismissed(storage, grace, now), false);
});
