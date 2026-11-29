import assert from "node:assert/strict";
import { test } from "node:test";
import { salesUrlOf } from "./license.sales.ts";

test("contact sales points at the sales form of the upgrade origin and hides for anything that is not a web URL", () => {
  assert.equal(salesUrlOf("https://marquekey.com/pricing?plan=team"), "https://marquekey.com/#contact-sales");
  for (const url of [null, "", "/pricing", "not a url", "javascript:alert(1)", "data:text/html,x", "mailto:a@b.test"]) {
    assert.equal(salesUrlOf(url), null, String(url));
  }
});
