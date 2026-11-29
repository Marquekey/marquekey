import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const DENO_SUITE = ["src/composite.test.ts", "src/jws.test.ts", "tools/vectors.test.ts"];
const RUNS_DENO = spawnSync("deno", ["--version"]).status === 0 || process.env.MARQUEKEY_REQUIRE_DENO === "1";

test.skipIf(!RUNS_DENO)(
  "the composite signatures, the JWS and every vector pass in Deno (F 5.11)",
  () => {
    const run = spawnSync(
      "deno",
      ["test", "--allow-all", "--import-map", "src/testing/deno-imports.json", ...DENO_SUITE],
      { cwd: PACKAGE_DIR, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } },
    );
    expect(run.error).toBeUndefined();
    expect(`${run.stdout}${run.stderr}`).toContain("0 failed");
    expect(run.status).toBe(0);
  },
  120_000,
);
