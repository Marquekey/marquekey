import assert from "node:assert/strict";
import { test } from "node:test";
import { CLI_ERRORS } from "@marquekey/contracts/cliErrors";
import { SDK_ERRORS } from "@marquekey/contracts/sdkErrors";
import { ERRORS } from "@marquekey/platform/errors";
import { parseFrontmatter } from "./build-content.ts";
import { errorCodePages, errorPageSlug } from "./build-errors.ts";

test("every code of the API, the SDK and the CLI has its own page with valid frontmatter", () => {
  const pages = errorCodePages();
  const codes = new Set([...Object.keys(ERRORS), ...SDK_ERRORS.map((e) => e.code), ...CLI_ERRORS.map((e) => e.code)]);
  assert.equal(pages.size, codes.size);
  for (const code of codes) {
    const source = pages.get(errorPageSlug(code));
    assert.ok(source, code);
    assert.equal(parseFrontmatter(source).frontmatter.title, code);
  }
});

test("a code in two catalogs shows both and a dotted code uses an underscore in its address", () => {
  const pages = errorCodePages();
  const both = pages.get("errors/mode_mismatch") ?? "";
  assert.match(both, /## In the API/);
  assert.match(both, /## In the SDKs/);
  assert.ok(pages.has("errors/server_status_suspended"));
  assert.equal(errorPageSlug("server_status.suspended"), "errors/server_status_suspended");
});

test("the generated pages never contain the long dash", () => {
  for (const source of errorCodePages().values()) {
    assert.ok(!source.includes("—"));
  }
});
