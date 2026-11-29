import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const SCENARIO = "src/testing/runtime-check.ts";
const EXPECTED = [
  "valid",
  true,
  "valid",
  25,
  "paused",
  "paused",
  "takeover_required",
  true,
  "unlicensed",
  ["activate", "revocations", "refresh", "refresh", "activate", "deactivate"],
  true,
  true,
  "valid",
  "trial",
  "Renew now",
  "valid",
  "unlicensed",
  true,
  "unlicensed",
  "invalid_config",
  "1.0.0",
  "binary",
];
const RUNS_DENO = spawnSync("deno", ["--version"]).status === 0 || process.env.MARQUEKEY_REQUIRE_DENO === "1";

function scenarioIn(command: string, args: string[]): unknown {
  return JSON.parse(execFileSync(command, [...args, SCENARIO], { cwd: PACKAGE_DIR, encoding: "utf8" }));
}

describe("the SDK runs in Bun, Node and Deno with WebCrypto Ed25519 (01 5.12)", () => {
  test("Bun", () => {
    expect(scenarioIn("bun", [])).toEqual(EXPECTED);
  });

  test("Node", () => {
    expect(scenarioIn("node", ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"])).toEqual(
      EXPECTED,
    );
  });

  test.skipIf(!RUNS_DENO)("Deno", () => {
    expect(
      scenarioIn("deno", ["run", "--allow-net", "--allow-read", "--allow-write", "--allow-env", "--allow-sys"]),
    ).toEqual(EXPECTED);
  });
});
