import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const NODE_FLAGS = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"];
const EXPECTED = { extended: ["function", "function", "function", "function"], state: "valid" };

function scenarioIn(command: string, args: string[], order: string): unknown {
  const output = execFileSync(command, [...args, "src/testing/zod-order.ts", order], {
    cwd: PACKAGE_DIR,
    encoding: "utf8",
  });
  return JSON.parse(output);
}

describe("importing the SDK builds no zod schema, so apps that extend zod work in any import order", () => {
  for (const order of ["sdk-first", "openapi-first"]) {
    test(`${order} in Bun and Node`, () => {
      expect(scenarioIn("bun", [], order)).toEqual(EXPECTED);
      expect(scenarioIn("node", NODE_FLAGS, order)).toEqual(EXPECTED);
    });
  }
});
