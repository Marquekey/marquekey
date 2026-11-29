import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CLI_GO_PATH,
  HTTP_GO_PATH,
  MCP_GO_PATH,
  RELAY_GO_PATH,
  renderCliCodesGo,
  renderHttpMessagesGo,
  renderMcpErrorsGo,
  renderRelayStatusesGo,
  renderSdkErrorsGo,
  SDK_GO_PATH,
} from "./sdk-errors-go.ts";

const root = join(import.meta.dirname, "..", "..");

test("the committed SDK Go file is what the generator produces (run bun tools/gen/sdk-errors-go.ts)", async () => {
  expect(await readFile(join(root, SDK_GO_PATH), "utf8")).toBe(renderSdkErrorsGo());
});

test("the committed CLI Go file is what the generator produces (run bun tools/gen/sdk-errors-go.ts)", async () => {
  expect(await readFile(join(root, CLI_GO_PATH), "utf8")).toBe(renderCliCodesGo());
});

test("the committed MCP Go file is what the generator produces (run bun tools/gen/sdk-errors-go.ts)", async () => {
  expect(await readFile(join(root, MCP_GO_PATH), "utf8")).toBe(renderMcpErrorsGo());
});

test("the committed HTTP messages Go file is what the generator produces (run bun tools/gen/sdk-errors-go.ts)", async () => {
  expect(await readFile(join(root, HTTP_GO_PATH), "utf8")).toBe(renderHttpMessagesGo());
});

test("the committed relay statuses Go file is what the generator produces (run bun tools/gen/sdk-errors-go.ts)", async () => {
  expect(await readFile(join(root, RELAY_GO_PATH), "utf8")).toBe(renderRelayStatusesGo());
});

test("generating twice gives identical bytes", () => {
  expect(renderSdkErrorsGo()).toBe(renderSdkErrorsGo());
  expect(renderCliCodesGo()).toBe(renderCliCodesGo());
  expect(renderMcpErrorsGo()).toBe(renderMcpErrorsGo());
  expect(renderRelayStatusesGo()).toBe(renderRelayStatusesGo());
});

test("the generated files are gofmt clean", () => {
  const result = spawnSync(
    "gofmt",
    [
      "-l",
      join(root, SDK_GO_PATH),
      join(root, HTTP_GO_PATH),
      join(root, CLI_GO_PATH),
      join(root, MCP_GO_PATH),
      join(root, RELAY_GO_PATH),
    ],
    {
      encoding: "utf8",
    },
  );
  expect(result.stdout).toBe("");
  expect(result.status).toBe(0);
});
