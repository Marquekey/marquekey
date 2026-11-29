import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const SCENARIO = "src/testing/helpers-check.ts";
const CONDITION = "--conditions=marquekey-dev-root";
const EXPECTED = [
  [200, 402, 200, 403],
  ["grace", "grace"],
  [402, 402, 402, 403],
  "expired",
  "expired",
  "valid",
  true,
  3,
  "dev",
  "invalid_document",
];

function scenarioIn(command: string, args: string[]): unknown {
  return JSON.parse(execFileSync(command, [...args, SCENARIO], { cwd: PACKAGE_DIR, encoding: "utf8" }));
}

describe("the helpers run in Bun and Node with the real SDK (02 5.15)", () => {
  test("Bun", () => {
    expect(scenarioIn("bun", [CONDITION])).toEqual(EXPECTED);
  });

  test("Node", () => {
    const flags = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", CONDITION];
    expect(scenarioIn("node", flags)).toEqual(EXPECTED);
  });
});
