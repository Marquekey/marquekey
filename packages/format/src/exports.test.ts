import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURES = ["resolve-verify.ts", "resolve-entries.ts"];
const NODE = process.versions.bun === undefined ? process.execPath : "node";
const NODE_FLAGS = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"];
const DEV_ROOT_CONDITION = "--conditions=marquekey-dev-root";
const BUILD_CONDITIONS = [[], ["--conditions=development"], ["--conditions=production"]];

function run(command: string, args: string[], cwd: string, env: Record<string, string> = {}): string {
  return execFileSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8" }).trim();
}

async function withConsumer(check: (dir: string) => void): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "marquekey-format-"));
  try {
    await mkdir(join(dir, "node_modules/@marquekey"), { recursive: true });
    await symlink(PACKAGE_DIR, join(dir, "node_modules/@marquekey/format"));
    for (const fixture of FIXTURES) {
      await copyFile(join(PACKAGE_DIR, "src/testing", fixture), join(dir, fixture.replace("resolve-verify", "entry")));
    }
    check(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the public surface is /verify, /sign, /schemas and /verifier-errors (F 5.11)", () => {
  test("package.json exports exactly those entries and maps ./verify to the dev-root file only under marquekey-dev-root", async () => {
    const manifest = JSON.parse(await readFile(join(PACKAGE_DIR, "package.json"), "utf8")) as {
      exports: Record<string, unknown>;
    };
    expect(manifest.exports).toEqual({
      "./verify": { "marquekey-dev-root": "./src/verify.dev-root.ts", default: "./src/verify.ts" },
      "./sign": "./src/sign.ts",
      "./schemas": "./src/schemas.ts",
      "./verifier-errors": "./src/verifier-errors.ts",
    });
  });

  test("Bun and Node resolve every entry from a consumer", async () => {
    await withConsumer((dir) => {
      expect(run("bun", ["resolve-entries.ts"], dir)).toBe("entries");
      expect(run(NODE, [...NODE_FLAGS, "resolve-entries.ts"], dir)).toBe("entries");
    });
  }, 60_000);
});

describe("the development root is only in the build chosen by the custom condition (F 5.7)", () => {
  test("Bun, Node, bun build and bun build --compile resolve the default build, also with development", async () => {
    await withConsumer((dir) => {
      for (const conditions of BUILD_CONDITIONS) {
        expect(run("bun", [...conditions, "entry.ts"], dir)).toBe("default");
        expect(run(NODE, [...NODE_FLAGS, ...conditions, "entry.ts"], dir)).toBe("default");
        run("bun", ["build", "entry.ts", "--target=bun", ...conditions, "--outfile=out.js"], dir);
        expect(run("bun", ["out.js"], dir)).toBe("default");
      }
      run("bun", ["build", "entry.ts", "--target=bun", "--outfile=dev.js"], dir, { NODE_ENV: "development" });
      expect(run("bun", ["dev.js"], dir)).toBe("default");
      run("bun", ["build", "entry.ts", "--compile", "--outfile=entry-bin"], dir);
      expect(run(join(dir, "entry-bin"), [], dir)).toBe("default");
    });
  }, 60_000);

  test("only the marquekey-dev-root condition selects the build that accepts devRoot", async () => {
    await withConsumer((dir) => {
      expect(run("bun", [DEV_ROOT_CONDITION, "entry.ts"], dir)).toBe("dev-root");
      expect(run(NODE, [...NODE_FLAGS, DEV_ROOT_CONDITION, "entry.ts"], dir)).toBe("dev-root");
      run("bun", ["build", "entry.ts", "--target=bun", DEV_ROOT_CONDITION, "--outfile=out.js"], dir);
      expect(run("bun", ["out.js"], dir)).toBe("dev-root");
    });
  }, 60_000);
});
