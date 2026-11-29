import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { GO_CODES_PATH, GO_MESSAGES_PATH, goCodes, goMessages } from "./export-go-codes.ts";

test("the codes the Go SDK tests read are the current TypeScript catalogs (run bun tools/export-go-codes.ts)", async () => {
  const committed: unknown = JSON.parse(await readFile(join(import.meta.dirname, "..", GO_CODES_PATH), "utf8"));
  expect(committed).toEqual(goCodes());
});

test("the messages the Go SDK tests read are the current TypeScript messages (run bun tools/export-go-codes.ts)", async () => {
  const committed: unknown = JSON.parse(await readFile(join(import.meta.dirname, "..", GO_MESSAGES_PATH), "utf8"));
  expect(committed).toEqual(goMessages());
});
