import assert from "node:assert/strict";
import { test } from "node:test";
import { extractSnippets, groupSnippets } from "./snippets.ts";

const PAGE = [
  "# Page",
  "",
  "```bash",
  "npm install",
  "```",
  "",
  "```ts",
  "not run",
  "```",
  "",
  "```ts test file=license.ts",
  "export const license = 1;",
  "```",
  "",
  "```ts test",
  'import { license } from "./license.ts";',
  "```",
  "",
  "```ts test hidden",
  "console.log(license);",
  "```",
  "",
].join("\n");

test("only the blocks marked test are extracted, with their file and hidden flags", () => {
  const snippets = extractSnippets("quickstarts/x", PAGE);
  assert.deepEqual(
    snippets.map(({ language, file, hidden }) => ({ language, file, hidden })),
    [
      { language: "ts", file: "license.ts", hidden: false },
      { language: "ts", file: null, hidden: false },
      { language: "ts", file: null, hidden: true },
    ],
  );
});

test("blocks of a page are grouped into files and the unnamed ones form the entry", () => {
  const [page] = groupSnippets(extractSnippets("quickstarts/x", PAGE));
  assert.equal(page?.entry, "main.ts");
  assert.deepEqual([...(page?.files.keys() ?? [])], ["license.ts", "main.ts"]);
  assert.match(page?.files.get("main.ts") ?? "", /import \{ license \}[\s\S]*console\.log/);
});

test("tsx blocks make the entry a tsx file and go blocks are a separate group", () => {
  const source = "```tsx test\nx\n```\n\n```go test file=a.go\npackage main\n```\n";
  const pages = groupSnippets(extractSnippets("p", source));
  assert.deepEqual(
    pages.map((page) => [page.language, page.entry]),
    [
      ["ts", "main.tsx"],
      ["go", "main.go"],
    ],
  );
});

test("a test block in another language, with an unsafe file or two go entries is rejected", () => {
  assert.throws(() => extractSnippets("p", "```python test\nx\n```\n"), /ts, tsx or go/);
  assert.throws(() => extractSnippets("p", "```ts test file=../x.ts\nx\n```\n"), /not a valid file/);
  assert.throws(() => groupSnippets(extractSnippets("p", "```go test\na\n```\n\n```go test\nb\n```\n")), /two go/);
});
