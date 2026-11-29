import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "./testing.tsx";

const { cleanLanguageTexts, LanguageTextFields, normalizeLanguageKey } = await import("./language-texts.tsx");

const LABELS = { en: "Seats", fr: "Sièges", "x-klingon": "  yoDwI'  ", es: "   " };

test("cleaning a text keeps unknown languages and drops only empty ones", () => {
  assert.deepEqual(cleanLanguageTexts(LABELS), { en: "Seats", fr: "Sièges", "x-klingon": "yoDwI'" });
});

test("the fields name known languages and mark the unknown ones", () => {
  const html = render(() => (
    <LanguageTextFields legend="Display names" values={LABELS} onChange={() => undefined} maxLength={100} />
  ));
  assert.match(html, /English/);
  assert.match(html, /العربية/);
  assert.match(html, /Unknown language \(fr\)/);
  assert.match(html, /Unknown language \(x-klingon\)/);
  assert.match(html, /dir="auto"/);
  assert.match(html, /dir="rtl"/);
  assert.match(html, /aria-label="Remove x-klingon"/);
  assert.match(html, /Add language/);
  assert.match(html, /placeholder="fr, x-klingon…"/);
});

test("with only known languages there is nothing to remove", () => {
  const html = render(() => (
    <LanguageTextFields legend="Name" values={{ en: "Seats" }} onChange={() => undefined} maxLength={80} />
  ));
  assert.doesNotMatch(html, /Unknown language/);
  assert.doesNotMatch(html, /Remove /);
});

test("a language key is trimmed and a known code keeps its canonical form", () => {
  assert.equal(normalizeLanguageKey("  PT-br "), "pt-BR");
  assert.equal(normalizeLanguageKey(" X-Klingon "), "X-Klingon");
});

test("cleaning keeps a key named like an object property as plain data", () => {
  const values = JSON.parse('{"__proto__":"x","en":"Seats"}');
  const clean = cleanLanguageTexts(values);
  assert.deepEqual(Object.keys(clean).sort(), ["__proto__", "en"]);
  assert.equal(Object.getPrototypeOf(clean), Object.prototype);
});
