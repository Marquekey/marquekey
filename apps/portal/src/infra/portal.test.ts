import assert from "node:assert/strict";
import { test } from "node:test";
import { apiPath, homeHref, isTestPath, mountOf, portalBasepath } from "./mode.ts";

test("the portal knows its mount and the test prefix on a store host and on its own domain", () => {
  assert.equal(portalBasepath("/portal/acme/licenses/lic_1"), "/portal");
  assert.equal(portalBasepath("/test/portal/acme"), "/test/portal");
  assert.equal(portalBasepath("/test/acme"), "/test");
  assert.equal(portalBasepath("/acme"), "");
  assert.equal(isTestPath("/test/portal"), true);
  assert.equal(isTestPath("/portal/test"), false);
  assert.equal(isTestPath("/testing/portal"), false);
  assert.equal(mountOf("/test/portal/a/CODE"), "/portal");
  assert.equal(mountOf("/portalx"), "");
});

test("on the public host the site root of the page is the basepath and prefixes every API call", () => {
  assert.equal(portalBasepath("/test/p/acme/server/licenses/lic_1", "/test/p/acme"), "/test/p/acme");
  assert.equal(portalBasepath("/p/acme/portal", "/p/acme"), "/p/acme");
  assert.equal(apiPath("/v1/portal/licenses", "/p/acme"), "/p/acme/v1/portal/licenses");
  assert.equal(apiPath("/v1/portal/licenses", null), "/v1/portal/licenses");
});

test("the home of the portal keeps its base path on every host", () => {
  assert.equal(homeHref("/test/resellers", null), "/test/");
  assert.equal(homeHref("/test/portal/resellers", null), "/test/portal/");
  assert.equal(homeHref("/acme/licenses/lic_1", null), "/");
  assert.equal(homeHref("/test/p/acme/resellers", "/test/p/acme"), "/test/p/acme/");
});
