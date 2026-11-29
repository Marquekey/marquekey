import assert from "node:assert/strict";
import { test } from "node:test";
import { menuKeyAction } from "./menu.tsx";

test("Tab dismisses the menu so focus leaving it does not leave it open", () => {
  assert.equal(menuKeyAction("Tab"), "dismiss");
  assert.equal(menuKeyAction("Escape"), "close");
  assert.equal(menuKeyAction("ArrowDown"), "step");
  assert.equal(menuKeyAction("a"), null);
});
