import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const layout = await readFile(new URL("./docs.layout.tsx", import.meta.url), "utf8");
const page = await readFile(new URL("./docs.page.tsx", import.meta.url), "utf8");

test("the active section tab is marked as current", () => {
  assert.match(layout, /aria-current=\{section\.id === activeSection \? "true" : undefined\}/);
});

test("the not found page sets the tab title and a failed load is not shown as not found", () => {
  assert.match(layout, /document\.title = t`Page not found \| Marquekey`/);
  assert.match(page, /page\.data === null\) \{\s*return <NotFound \/>/);
  assert.match(page, /page\.isError\) \{\s*return <PageLoadError/);
  assert.doesNotMatch(page, /page\.isError \|\| page\.data === null/);
});

test("the page moves focus to the heading after a navigation and marks the language of its text", () => {
  assert.match(page, /heading\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(page, /<header lang=\{page\.data\.lang\}/);
  assert.match(page, /lang=\{page\.data\?\.lang\} className="docs-content"/);
});
