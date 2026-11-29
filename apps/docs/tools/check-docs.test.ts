import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkDocs, findSpanishLines, jsonBlockProblems } from "./check-docs.ts";

test("the documentation of the repository passes every check", async () => {
  const problems = await checkDocs({
    docsDir: fileURLToPath(new URL("..", import.meta.url)),
    repoRoot: fileURLToPath(new URL("../../..", import.meta.url)),
  });
  assert.deepEqual(problems, []);
});

test("Spanish text is reported with its line", () => {
  assert.deepEqual(findSpanishLines("Fine\nCrear una cuenta"), [{ line: 2, text: "Crear una cuenta" }]);
  assert.deepEqual(findSpanishLines("Create an account"), []);
});

test("a json block that does not parse is reported", () => {
  assert.equal(jsonBlockProblems("a/b", '```json\n{"a": 1}\n```').length, 0);
  assert.equal(jsonBlockProblems("a/b", "```json\n{a: 1}\n```").length, 1);
});
