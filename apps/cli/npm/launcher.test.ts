import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildManifest, parseSums } from "./scripts/manifest.mjs";
import { stage } from "./scripts/stage.mjs";

const launcherSource = join(import.meta.dir, "bin", "marquekey.js");
const { resolveBinary, PLATFORMS } = require(launcherSource) as {
  resolveBinary: (platform: string, arch: string, resolve: (id: string) => string) => { path?: string; error?: string };
  PLATFORMS: string[];
};

function project() {
  const root = mkdtempSync(join(tmpdir(), "marquekey-launcher-"));
  const bin = join(root, "node_modules", "@marquekey", "cli", "bin");
  mkdirSync(bin, { recursive: true });
  copyFileSync(launcherSource, join(bin, "marquekey.js"));
  return { root, launcher: join(bin, "marquekey.js") };
}

describe("resolveBinary", () => {
  test("asks for the package of the platform", () => {
    const asked: string[] = [];
    const found = resolveBinary("linux", "arm64", (id) => {
      asked.push(id);
      return `/found/${id}`;
    });
    expect(asked).toEqual(["@marquekey/cli-linux-arm64/bin/marquekey"]);
    expect(found.path).toBe("/found/@marquekey/cli-linux-arm64/bin/marquekey");
  });

  test("refuses windows and intel macs and names the supported platforms", () => {
    expect(resolveBinary("win32", "x64", (id) => id).error).toContain(
      "Supported platforms: linux-x64, linux-arm64, darwin-arm64.",
    );
    expect(resolveBinary("darwin", "x64", (id) => id).error).toContain("no binary for darwin-x64");
  });

  test("names the package to install when it is missing", () => {
    const found = resolveBinary("darwin", "arm64", () => {
      throw new Error("not found");
    });
    expect(found.error).toContain("@marquekey/cli-darwin-arm64 is not installed");
    expect(found.error).toContain("--omit=optional");
    expect(found.error).toContain("github.com/marquekey/marquekey/releases");
  });

  test("lists the supported platforms for an unsupported one", () => {
    const found = resolveBinary("freebsd", "x64", () => "never");
    expect(found.error).toContain("no binary for freebsd-x64");
    for (const key of PLATFORMS) {
      expect(found.error).toContain(key);
    }
  });
});

describe.skipIf(process.platform === "win32")("the launcher as a process", () => {
  test("runs the binary of the platform with the same arguments and exit code", () => {
    const { root, launcher } = project();
    const folder = join(root, "node_modules", "@marquekey", `cli-${process.platform}-${process.arch}`, "bin");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "marquekey"), '#!/bin/sh\necho "args:$*"\nexit 7\n');
    chmodSync(join(folder, "marquekey"), 0o755);
    const run = spawnSync(process.execPath, [launcher, "dev", "--json"], { encoding: "utf8" });
    expect(run.stdout.trim()).toBe("args:dev --json");
    expect(run.status).toBe(7);
  });

  test("says which package to install when the platform package is missing", () => {
    const { launcher } = project();
    const run = spawnSync(process.execPath, [launcher, "--version"], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`@marquekey/cli-${process.platform}-${process.arch} is not installed`);
  });
});

describe("stage", () => {
  test("writes three platform packages with os, cpu and no install scripts, and a launcher that depends on them", () => {
    const dist = mkdtempSync(join(tmpdir(), "marquekey-dist-"));
    for (const target of ["linux-amd64", "linux-arm64", "darwin-arm64"]) {
      mkdirSync(join(dist, target), { recursive: true });
      writeFileSync(join(dist, target, "marquekey"), target);
    }
    const out = mkdtempSync(join(tmpdir(), "marquekey-stage-"));
    stage({ version: "1.2.3", scope: "@marquekey", name: "marquekey", dist, out });
    const launcher = JSON.parse(readFileSync(join(out, "cli", "package.json"), "utf8"));
    expect(launcher.name).toBe("marquekey");
    expect(launcher.version).toBe("1.2.3");
    expect(Object.keys(launcher.optionalDependencies).sort()).toEqual(
      PLATFORMS.map((key) => `@marquekey/cli-${key}`).sort(),
    );
    expect(Object.values(launcher.optionalDependencies)).toEqual(Array(3).fill("1.2.3"));
    expect(launcher.scripts).toBeUndefined();
    const mac = JSON.parse(readFileSync(join(out, "cli-darwin-arm64", "package.json"), "utf8"));
    expect(mac.os).toEqual(["darwin"]);
    expect(mac.cpu).toEqual(["arm64"]);
    expect(mac.scripts).toBeUndefined();
    expect(readFileSync(join(out, "cli-darwin-arm64", "bin", "marquekey"), "utf8")).toBe("darwin-arm64");
    expect(launcher.license).toBe("SEE LICENSE IN LICENSE.md");
    for (const folder of ["cli", ...PLATFORMS.map((key) => `cli-${key}`)]) {
      expect(readFileSync(join(out, folder, "LICENSE.md"), "utf8")).toStartWith("# License");
      expect(readFileSync(join(out, folder, "NOTICE"), "utf8")).toContain("Apache License 2.0");
      expect(JSON.parse(readFileSync(join(out, folder, "package.json"), "utf8")).files).toContain("NOTICE");
    }
  });
});

describe("manifest", () => {
  const names = ["linux_amd64", "linux_arm64", "darwin_arm64"];
  const sums = parseSums(names.map((name, index) => `${String(index).repeat(64)}  marquekey_1.2.3_${name}`).join("\n"));

  test("lists the three files of the release and keeps the earlier releases", () => {
    const previous = {
      version: "1.2.2",
      cli: { releases: [{ version: "1.2.2", minimumServerVersion: "0.1.0", files: {} }] },
    };
    const manifest = buildManifest({ version: "1.2.3", minimumServerVersion: "0.2.0", sums, previous });
    expect(manifest.version).toBe("1.2.3");
    expect(manifest.cli.releases.map((release: { version: string }) => release.version)).toEqual(["1.2.3", "1.2.2"]);
    expect(Object.keys(manifest.cli.releases[0].files).sort()).toEqual(["darwin/arm64", "linux/amd64", "linux/arm64"]);
    expect(manifest.cli.releases[0].files["darwin/arm64"].path).toBe("marquekey_1.2.3_darwin_arm64");
  });

  test("fails when a checksum is missing", () => {
    expect(() => buildManifest({ version: "1.2.3", minimumServerVersion: "0.2.0", sums: {} })).toThrow(
      /missing the SHA-256/,
    );
  });
});
