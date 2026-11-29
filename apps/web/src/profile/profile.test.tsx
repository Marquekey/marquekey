import assert from "node:assert/strict";
import { test } from "node:test";
import "../infra/testing.tsx";

const { accountChanges, INSTANCE_LANGUAGE } = await import("./profile.queries.ts");

test("saving only the name does not send a locale for someone who follows the instance language", () => {
  assert.deepEqual(accountChanges({ name: "Ana", locale: INSTANCE_LANGUAGE }, { name: "A", locale: null }), {
    name: "Ana",
  });
});

test("the locale is sent when it changed, and null returns to the instance language", () => {
  assert.deepEqual(accountChanges({ name: "A", locale: "es" }, { name: "A", locale: null }), {
    name: "A",
    locale: "es",
  });
  assert.deepEqual(accountChanges({ name: "A", locale: INSTANCE_LANGUAGE }, { name: "A", locale: "es" }), {
    name: "A",
    locale: null,
  });
  assert.deepEqual(accountChanges({ name: "B", locale: "es" }, { name: "A", locale: "es" }), { name: "B" });
});
