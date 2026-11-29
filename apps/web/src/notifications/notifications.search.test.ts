import assert from "node:assert/strict";
import { test } from "node:test";
import { filtersOf, searchOf, validateInboxSearch } from "./notifications.search.ts";

test("the inbox filters survive a round trip through the address", () => {
  const filters = { isUnreadOnly: true, severity: "warning", group: "integrations" } as const;
  assert.deepEqual(searchOf(filters), { unread: true, severity: "warning", group: "integrations" });
  assert.deepEqual(
    filtersOf(validateInboxSearch({ unread: "true", severity: "warning", group: "integrations" })),
    filters,
  );
  assert.deepEqual(searchOf({ isUnreadOnly: false, severity: "", group: "" }), {});
});

test("values the inbox cannot filter by are dropped", () => {
  assert.deepEqual(validateInboxSearch({ unread: "yes", severity: "toString", group: ["trust"], q: "x" }), {});
  assert.deepEqual(filtersOf({}), { isUnreadOnly: false, severity: "", group: "" });
});
