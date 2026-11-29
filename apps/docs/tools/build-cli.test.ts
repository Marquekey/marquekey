import assert from "node:assert/strict";
import { test } from "node:test";
import { renderCliReference } from "./build-cli.ts";

const DOCUMENT = {
  result: {
    globalFlags: [{ name: "json", type: "bool", default: "false", description: "write JSON" }],
    commands: [
      {
        path: "auth login",
        usage: "auth login [flags]",
        description: "Sign in",
        flags: [{ name: "url", shorthand: "u", type: "string", default: "", description: "server URL" }],
        requiresSession: false,
        output: "document",
      },
      {
        path: "api licenses list",
        usage: "api licenses list [flags]",
        description: "",
        flags: [],
        requiresSession: true,
        operationId: "licenses.list",
        output: "document",
      },
    ],
  },
};

test("the reference lists curated commands with flags and generated ones by resource", () => {
  const page = renderCliReference(DOCUMENT);
  assert.match(page, /^## auth login$/m);
  assert.match(page, /marquekey auth login \[flags\]/);
  assert.match(page, /\| `-u`, `--url` \| string \| {2}\| server URL \|/);
  assert.match(page, /^### api licenses$/m);
  assert.match(page, /- `api licenses list`$/m);
});
