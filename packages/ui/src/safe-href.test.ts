import assert from "node:assert/strict";
import { test } from "node:test";
import { safeHref } from "./safe-href.ts";

test("accepts https, mailto and internal paths", () => {
  assert.equal(safeHref("https://store.example.test/buy"), "https://store.example.test/buy");
  assert.equal(safeHref("mailto:sales@example.test"), "mailto:sales@example.test");
  assert.equal(safeHref("/platform/license"), "/platform/license");
});

test("rejects dangerous schemes, http, empty values and paths that leave the origin", () => {
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("data:text/html,<script>1</script>"), null);
  assert.equal(safeHref("http://store.example.test"), null);
  assert.equal(safeHref("//evil.example.test"), null);
  assert.equal(safeHref("/\t/evil.example.test"), null);
  assert.equal(safeHref("/\n/evil.example.test"), null);
  assert.equal(safeHref("/\r\\evil.example.test"), null);
  assert.equal(safeHref(" //evil.example.test"), null);
  assert.equal(safeHref("java\tscript:alert(1)"), null);
  assert.equal(safeHref("relative/path"), null);
  assert.equal(safeHref(""), null);
  assert.equal(safeHref(null), null);
  assert.equal(safeHref(undefined), null);
});
