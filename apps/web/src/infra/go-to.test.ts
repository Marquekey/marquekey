import assert from "node:assert/strict";
import { test } from "node:test";
import { navigableUrl } from "./go-to.ts";

test("only https and same-origin paths can be navigated to", () => {
  assert.equal(navigableUrl("https://connect.stripe.com/oauth"), "https://connect.stripe.com/oauth");
  assert.equal(navigableUrl("/dashboard"), "/dashboard");
  assert.equal(navigableUrl("javascript:alert(1)"), null);
  assert.equal(navigableUrl("http://example.test"), null);
  assert.equal(navigableUrl("mailto:a@example.test"), null);
  assert.equal(navigableUrl("//evil.test"), null);
  assert.equal(navigableUrl(null), null);
});
