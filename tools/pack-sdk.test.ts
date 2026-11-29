import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { repositoryRoot } from "./files.ts";
import { packSdk, publishedManifest } from "./pack-sdk.ts";

const ROOT = repositoryRoot();
const NAMES = ["contracts", "format", "sdk"];

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

describe("pack-sdk builds the npm artifact of the SDK (F2-35)", () => {
  test("the published manifest carries the subpath imports compiled and the engines as declared", () => {
    const manifest = publishedManifest(
      {
        name: "@marquekey/format",
        exports: { "./verify": "./src/verify.ts" },
        imports: { "#mldsa": { browser: "./src/mldsa.browser.ts", default: "./src/mldsa.webcrypto.ts" } },
        engines: { node: ">=24.7" },
      },
      "1.2.3",
      "packages/format",
    );
    expect(manifest.imports).toEqual({
      "#mldsa": { types: "./mldsa.webcrypto.d.ts", browser: "./mldsa.browser.js", default: "./mldsa.webcrypto.js" },
    });
    expect(manifest.engines).toEqual({ node: ">=24.7" });
    expect(publishedManifest({ name: "x", exports: {} }, "1.2.3", "x")).not.toContainKey("imports");
  });

  test("three tarballs with compiled ESM, declarations and normal versions install and run in Node and Bun", async () => {
    const dir = await mkdtemp(join(tmpdir(), "marquekey-pack-"));
    try {
      const tarballs = await packSdk(join(dir, "out"), ROOT);
      const sha = run("git", ["rev-parse", "--short", "HEAD"], ROOT).trim();
      expect(tarballs.map((tarball) => basename(tarball))).toEqual(
        NAMES.map((name) => `marquekey-${name}-0.0.0-${sha}.tgz`),
      );
      const project = join(dir, "project");
      for (const [index, name] of NAMES.entries()) {
        const target = join(project, "node_modules/@marquekey", name);
        await mkdir(target, { recursive: true });
        run("tar", ["-xzf", tarballs[index] as string, "-C", target, "--strip-components=1"], dir);
        const files = run("tar", ["-tzf", tarballs[index] as string], dir).split("\n");
        expect(files.filter((file) => /\.test\.|\/src\/|\.ts$/.test(file) && !file.endsWith(".d.ts"))).toEqual([]);
        const manifest = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
        expect(files).toContain(`package/${manifest.license.replace("SEE LICENSE IN ", "")}`);
      }
      const format = JSON.parse(await readFile(join(project, "node_modules/@marquekey/format/package.json"), "utf8"));
      expect(format.dependencies).toEqual({ "@noble/post-quantum": "0.5.4", zod: "4.6.7" });
      for (const target of Object.values(format.imports["#mldsa"]) as string[]) {
        expect(run("tar", ["-tzf", tarballs[1] as string], dir).split("\n")).toContain(`package/${target.slice(2)}`);
      }
      const sdk = JSON.parse(await readFile(join(project, "node_modules/@marquekey/sdk/package.json"), "utf8"));
      expect(sdk.dependencies).toEqual({
        "@marquekey/contracts": `0.0.0-${sha}`,
        "@marquekey/format": `0.0.0-${sha}`,
        zod: "4.6.7",
      });
      expect(Object.keys(sdk.exports)).toEqual([
        ".",
        "./messages",
        "./testing",
        "./hono",
        "./express",
        "./dev",
        "./react",
        "./ui",
        "./ui/handler",
      ]);
      const sdkFiles = run("tar", ["-tzf", tarballs[2] as string], dir).split("\n");
      expect(sdkFiles).toContain("package/react/index.js");
      expect(sdkFiles).toContain("package/react/index.d.ts");
      expect(sdkFiles).toContain("package/ui/index.js");
      expect(sdkFiles).toContain("package/ui/index.d.ts");
      expect(sdkFiles).toContain("package/ui/handler.js");
      expect(sdk.peerDependencies).toEqual({ express: ">=4", hono: ">=4", react: ">=18" });
      expect(sdk.peerDependenciesMeta).toEqual({
        express: { optional: true },
        hono: { optional: true },
        react: { optional: true },
      });
      expect(sdk.exports["."]).toEqual({
        types: "./index.d.ts",
        "marquekey-dev-root": "./index.dev-root.js",
        default: "./index.js",
      });
      await symlink(
        await realpath(join(ROOT, "packages/sdk-ts/node_modules/zod")),
        join(project, "node_modules/zod"),
        "dir",
      );
      await copyFile(join(ROOT, "tools/pack-sdk.consumer.mjs"), join(project, "consumer.test.mjs"));
      expect(run("node", ["--test", "--test-reporter=tap", "consumer.test.mjs"], project)).toContain("# pass 2");
      expect(() => run("bun", ["test", "./consumer.test.mjs"], project)).not.toThrow();
      const load = (entry: string) =>
        run(
          "node",
          ["--input-type=module", "-e", `import("${entry}").then((m) => console.log(Object.keys(m).join()))`],
          project,
        );
      expect(load("@marquekey/sdk/ui/handler")).toBe("licenseScreenHandler\n");
      expect(() => load("@marquekey/sdk/ui")).toThrow(/react/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
