import assert from "node:assert/strict";
import { test } from "node:test";
import { isCompleteUserCode, normalizeUserCode } from "./auth.cli-login.ts";

test("the code a person types becomes XXXX-XXXX with the letters of the alphabet of codes", () => {
  assert.equal(normalizeUserCode("bcdf ghjk"), "BCDF-GHJK");
  assert.equal(normalizeUserCode("BCDF-GHJK"), "BCDF-GHJK");
  assert.equal(normalizeUserCode("bcd"), "BCD");
  assert.equal(normalizeUserCode("bcdfghjkmn"), "BCDF-GHJK");
  assert.equal(normalizeUserCode("ba-ce"), "BC");
  assert.equal(isCompleteUserCode(normalizeUserCode("bcdfghjk")), true);
  assert.equal(isCompleteUserCode("BCDF-GHJ"), false);
  assert.equal(isCompleteUserCode("BCDF-GHJA"), false);
});
