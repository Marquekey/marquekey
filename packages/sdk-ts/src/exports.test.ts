import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const NODE = process.versions.bun === undefined ? process.execPath : "node";
const NODE_FLAGS = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"];
const DEV_ROOT_CONDITION = "--conditions=marquekey-dev-root";
const BUILD_CONDITIONS = [[], ["--conditions=development"], ["--conditions=production"]];

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

async function withConsumer(check: (dir: string) => void): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "marquekey-sdk-"));
  try {
    await mkdir(join(dir, "node_modules/@marquekey"), { recursive: true });
    await symlink(PACKAGE_DIR, join(dir, "node_modules/@marquekey/sdk"));
    await symlink(join(PACKAGE_DIR, "../format"), join(dir, "node_modules/@marquekey/format"));
    await copyFile(join(PACKAGE_DIR, "src/testing/resolve-build.ts"), join(dir, "entry.ts"));
    check(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the package exports the SDK, its messages and the testing kit (contratos 11; F2-35)", () => {
  test("the root entry has the default and the dev-root builds, ./messages, ./testing and the helpers", async () => {
    const manifest = JSON.parse(await readFile(join(PACKAGE_DIR, "package.json"), "utf8")) as {
      exports: Record<string, unknown>;
    };
    expect(manifest.exports).toEqual({
      ".": { "marquekey-dev-root": "./src/index.dev-root.ts", default: "./src/index.ts" },
      "./messages": "./src/messages/index.ts",
      "./testing": "./src/testing/index.ts",
      "./hono": "./src/hono/index.ts",
      "./express": "./src/express/index.ts",
      "./dev": "./src/dev/index.ts",
      "./react": "./src/react/index.ts",
      "./ui": "./src/ui/index.ts",
      "./ui/handler": "./src/ui/handler.ts",
    });
  });
});

describe("devPublicKey only counts in the build of the custom condition (F 5.7)", () => {
  test("Bun, Node, bun build and bun build --compile ignore it with dev_root_ignored, also with development", async () => {
    await withConsumer((dir) => {
      for (const conditions of BUILD_CONDITIONS) {
        expect(run("bun", [...conditions, "entry.ts"], dir)).toBe("default");
        expect(run(NODE, [...NODE_FLAGS, ...conditions, "entry.ts"], dir)).toBe("default");
        run("bun", ["build", "entry.ts", "--target=bun", ...conditions, "--outfile=out.js"], dir);
        expect(run("bun", ["out.js"], dir)).toBe("default");
      }
      run("bun", ["build", "entry.ts", "--compile", "--outfile=entry-bin"], dir);
      expect(run(join(dir, "entry-bin"), [], dir)).toBe("default");
    });
  }, 120_000);

  test("only the marquekey-dev-root condition accepts it", async () => {
    await withConsumer((dir) => {
      expect(run("bun", [DEV_ROOT_CONDITION, "entry.ts"], dir)).toBe("dev-root");
      expect(run(NODE, [...NODE_FLAGS, DEV_ROOT_CONDITION, "entry.ts"], dir)).toBe("dev-root");
      run("bun", ["build", "entry.ts", "--target=bun", DEV_ROOT_CONDITION, "--outfile=out.js"], dir);
      expect(run("bun", ["out.js"], dir)).toBe("dev-root");
    });
  }, 60_000);
});
