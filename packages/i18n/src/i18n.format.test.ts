import assert from "node:assert/strict";
import { test } from "node:test";
import { setupI18n } from "@lingui/core";

function i18nFor(locale: string) {
  return setupI18n({ locale, messages: { [locale]: {} } });
}

test("numbers use the separators of the language in effect", () => {
  assert.equal(i18nFor("es").number(1234.5), "1234,5");
  assert.equal(i18nFor("es").number(12345.5), "12.345,5");
  assert.equal(i18nFor("en").number(1234.5), "1,234.5");
  assert.equal(i18nFor("pt-BR").number(1234.5), "1.234,5");
});

test("dates use the order of the language in effect", () => {
  const date = new Date("2026-03-04T12:00:00.000Z");
  const options = { dateStyle: "short", timeZone: "UTC" } as const;
  assert.equal(i18nFor("en").date(date, options), "3/4/26");
  assert.equal(i18nFor("es").date(date, options), "4/3/26");
  assert.equal(i18nFor("pt-BR").date(date, options), "04/03/2026");
});

test("plural rules of Brazilian Portuguese put zero in the one category", () => {
  assert.equal(new Intl.PluralRules("pt-BR").select(0), "one");
  assert.equal(new Intl.PluralRules("pt-BR").select(2), "other");
});

test("the letter ñ sorts after n and before o in Spanish", () => {
  const sorted = ["o", "ñ", "n", "z"].sort(new Intl.Collator("es").compare);
  assert.deepEqual(sorted, ["n", "ñ", "o", "z"]);
});
