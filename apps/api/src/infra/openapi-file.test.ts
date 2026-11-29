import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { CLI_OPENAPI_FILE, cliOpenApiDocument } from "../../scripts/openapi.document.ts";

test("the OpenAPI file of the CLI is the one the API generates", async () => {
  const committed: unknown = JSON.parse(await readFile(CLI_OPENAPI_FILE, "utf8"));
  expect(JSON.parse(JSON.stringify(cliOpenApiDocument()))).toEqual(committed);
});
