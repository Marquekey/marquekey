import assert from "node:assert/strict";
import { test } from "node:test";
import { navActiveOf } from "./nav.ts";

const PATHS = ["/", "/products", "/products/meters", "/products/releases", "/licenses"];

test("a page that has its own entry under another entry does not light up the parent", () => {
  assert.equal(navActiveOf(PATHS, "/products", "/products/meters").current, false);
  assert.equal(navActiveOf(PATHS, "/products/meters", "/products/meters").current, true);
});

test("a detail page lights up the entry it belongs to", () => {
  assert.equal(navActiveOf(PATHS, "/products", "/products/prod_1").current, true);
});

test("an entry without narrower siblings keeps the default matching", () => {
  assert.equal(navActiveOf(PATHS, "/licenses", "/licenses").exact, false);
  assert.equal(navActiveOf(PATHS, "/products", "/products").exact, true);
});
