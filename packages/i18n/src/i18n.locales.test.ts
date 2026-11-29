import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeLocale, parseAcceptLanguage, resolveLocale } from "./i18n.locales.ts";
import { defineMessage } from "./i18n.messages.ts";

test("resolveLocale normalizes the code and falls back to the language without region, then to a region of the language", () => {
  assert.equal(normalizeLocale("es-ar"), "es-AR");
  assert.equal(normalizeLocale("zh_hant"), "zh-Hant");
  assert.equal(resolveLocale("es-ar", ["en", "es-AR", "es"]), "es-AR");
  assert.equal(resolveLocale("es-AR"), "es");
  assert.equal(resolveLocale("ES"), "es");
  assert.equal(resolveLocale("pt"), "pt-BR");
  assert.equal(resolveLocale("pt-br"), "pt-BR");
  assert.equal(resolveLocale("pt-PT"), "pt-BR");
  assert.equal(resolveLocale("pt", ["en", "pt-PT", "pt"]), "pt");
  assert.equal(resolveLocale("xx"), null);
  assert.equal(resolveLocale(null), null);
  assert.equal(resolveLocale(""), null);
});

test("the effective locale chains the user, the instance and English", () => {
  const effective = (user: string | null, instance: string) => resolveLocale(user) ?? resolveLocale(instance) ?? "en";
  assert.equal(effective(null, "es"), "es");
  assert.equal(effective("xx", "es"), "es");
  assert.equal(effective("en", "es"), "en");
  assert.equal(effective(null, "xx"), "en");
});

test("parseAcceptLanguage orders by quality and drops wildcards and junk", () => {
  assert.deepEqual(parseAcceptLanguage("es-AR,es;q=0.9,en;q=0.8"), ["es-AR", "es", "en"]);
  assert.deepEqual(parseAcceptLanguage("en;q=0.5, es"), ["es", "en"]);
  assert.deepEqual(parseAcceptLanguage("*"), []);
  assert.deepEqual(parseAcceptLanguage("fr;q=0, en"), ["en"]);
  assert.deepEqual(parseAcceptLanguage(";;;"), []);
  assert.deepEqual(parseAcceptLanguage(null), []);
});

test("defineMessage computes the same id as the Lingui macros", () => {
  assert.equal(defineMessage("Add a server").id, "-eUkBB");
  assert.equal(defineMessage("Open", "status").id, "9BV8rN");
  assert.notEqual(defineMessage("Open", "verb").id, "9BV8rN");
  assert.deepEqual(defineMessage("Open", "status"), { id: "9BV8rN", message: "Open", context: "status" });
});

test("parseAcceptLanguage reads at most twenty entries and survives malformed headers", () => {
  const filler = Array.from({ length: 100 }, (_, index) => `x${index}`);
  assert.equal(parseAcceptLanguage(filler.join(",")).length, 20);
  assert.equal(parseAcceptLanguage(`${filler.join(",")},es`).includes("es"), false);
  assert.deepEqual(parseAcceptLanguage("es;q=abc, en"), ["en"]);
  assert.deepEqual(parseAcceptLanguage(",,, ;q=1, es-AR;q=0.9;x=1"), ["es-AR"]);
  assert.deepEqual(parseAcceptLanguage("es;q=0.5, en;q=0.5, fr"), ["fr", "es", "en"]);
});
