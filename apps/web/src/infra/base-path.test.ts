import assert from "node:assert/strict";
import { test } from "node:test";
import { appPath } from "./base-path.ts";

test("paths that leave the SPA start at the base path Vite was built with", () => {
  assert.equal(appPath("/organization/sso", "/dashboard/"), "/dashboard/organization/sso");
  assert.equal(appPath("/organization/sso", "/panel/"), "/panel/organization/sso");
  assert.equal(appPath("/organization/sso", "/"), "/organization/sso");
});
