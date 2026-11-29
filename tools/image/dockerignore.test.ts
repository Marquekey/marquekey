import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "../..");

function files(directory: string, prefix = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(directory, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

test("the build context leaves out env files, test data, dependencies and tests", () => {
  const context = mkdtempSync(join(tmpdir(), "mk-dockerignore-"));
  try {
    cpSync(join(REPO, ".dockerignore"), join(context, ".dockerignore"));
    for (const path of [
      ".env",
      "apps/api/.env.local",
      "tools/install/testdata/fixture",
      "apps/relay/testdata/vector.json",
      "apps/api/node_modules/dep/index.js",
      "apps/api/src/app.test.ts",
      "apps/api/src/app.ts",
    ]) {
      mkdirSync(join(context, path, ".."), { recursive: true });
      writeFileSync(join(context, path), "witness");
    }
    writeFileSync(join(context, "Dockerfile"), "FROM scratch\nCOPY . /\n");
    const out = join(context, "out");
    execFileSync("docker", ["build", "-q", "--output", `type=local,dest=${out}`, context], { stdio: "ignore" });
    expect(files(out).sort()).toEqual([".dockerignore", "Dockerfile", "apps/api/src/app.ts"]);
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}, 300_000);
