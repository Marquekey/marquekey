import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packSdk } from "../../../../tools/pack-sdk.ts";

const CLI_MODULE = fileURLToPath(new URL("../..", import.meta.url));
const REPOSITORY = join(CLI_MODULE, "../..");
const FIXTURES = join(CLI_MODULE, "test/fixtures/init");
const SDK_GO = join(REPOSITORY, "packages/sdk-go");
const LOCAL_SERVER = "http://127.0.0.1:4242";
const CONDITION = "--conditions=marquekey-dev-root";
const PROBE = `import { license } from "./license";
const [key, bundle] = process.argv.slice(2);
if (bundle) {
  try {
    await license.installBundle(bundle);
    console.log(JSON.stringify({ installed: true }));
  } catch (error) {
    console.log(JSON.stringify({ code: (error as { code?: string }).code, cause: (error as { cause?: string }).cause }));
  }
} else {
  try {
    await license.activate(key as string);
    console.log(JSON.stringify({ state: license.state }));
  } catch (error) {
    console.log(JSON.stringify({ code: (error as { code?: string }).code, cause: (error as { cause?: string }).cause }));
  }
}
`;
const UNKNOWN_ROOT = { code: "invalid_document", cause: "unknown_root" };
const NO_PUBLIC_KEY = { code: "invalid_config" };
const RESOLVE = `console.log(import.meta.resolve("#marquekey-dev"));
`;

let root = "";
let binary = "";
let serverUrl = "";
let licenseKey = "";
let server: ReturnType<typeof spawn> | undefined;

const tsc = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));

function environment(config: string): NodeJS.ProcessEnv {
  return { ...process.env, XDG_CONFIG_HOME: config, NO_COLOR: "1" };
}

function mk(args: string[], cwd: string, config = join(root, "config")) {
  return spawnSync(binary, args, { cwd, encoding: "utf8", env: environment(config) });
}

function linkPackage(name: string, from: string) {
  const target = join(root, "node_modules", name);
  mkdirSync(dirname(target), { recursive: true });
  symlinkSync(realpathSync(from), target, "dir");
}

function project(fixture: string): string {
  const directory = join(root, fixture);
  cpSync(join(FIXTURES, fixture), directory, { recursive: true });
  return directory;
}

function init(directory: string) {
  const first = mk(["init", "--yes", "--no-install", "--json"], directory);
  expect(first.status).toBe(0);
  const pkgPath = join(directory, "package.json");
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    pkg.dependencies = { ...pkg.dependencies, "@marquekey/sdk": "*" };
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  const second = mk(["init", "--yes", "--no-install", "--json"], directory);
  expect(second.status).toBe(0);
  expect(JSON.parse(second.stdout).result.changes).toEqual([]);
  return JSON.parse(first.stdout).result;
}

function pointAtLocalServer(directory: string, file: string) {
  const path = join(directory, file);
  writeFileSync(path, readFileSync(path, "utf8").replace(LOCAL_SERVER, serverUrl));
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "marquekey-init-"));
  binary = join(root, "marquekey");
  const built = spawnSync("go", ["build", "-o", binary, "./cmd/marquekey"], { cwd: CLI_MODULE, encoding: "utf8" });
  if (built.status !== 0) {
    throw new Error(`go build failed: ${built.stderr}`);
  }
  const tarballs = await packSdk(join(root, "tarballs"), REPOSITORY);
  for (const [index, name] of ["contracts", "format", "sdk"].entries()) {
    const target = join(root, "node_modules/@marquekey", name);
    mkdirSync(target, { recursive: true });
    execFileSync("tar", ["-xzf", tarballs[index] as string, "-C", target, "--strip-components=1"]);
  }
  const sdkModules = join(REPOSITORY, "packages/sdk-ts/node_modules");
  for (const name of ["zod", "hono", "express", "react", "@types/express", "@types/react"]) {
    linkPackage(name, join(sdkModules, name));
  }
  linkPackage("@types/node", join(REPOSITORY, "node_modules/@types/node"));
  const started = spawn(binary, ["dev", "--port", "0", "--json"], { env: environment(join(root, "config")) });
  server = started;
  const ready = await new Promise<{ url: string; licenseKey: string }>((resolve, reject) => {
    let buffered = "";
    started.stdout.on("data", (chunk: Buffer) => {
      buffered += chunk.toString();
      for (const line of buffered.split("\n")) {
        if (line.includes('"type":"ready"')) {
          resolve(JSON.parse(line));
        }
      }
    });
    started.on("exit", () => reject(new Error(`dev server exited: ${buffered}`)));
  });
  serverUrl = ready.url;
  licenseKey = ready.licenseKey;
}, 600_000);

afterAll(() => {
  server?.kill();
  rmSync(root, { recursive: true, force: true });
});

function typecheck(directory: string, emit = false) {
  const run = spawnSync(process.execPath, [tsc, "-p", directory, ...(emit ? [] : ["--noEmit"])], { encoding: "utf8" });
  expect(run.stdout + run.stderr).toBe("");
  expect(run.status).toBe(0);
}

function runProbe(directory: string, args: string[], runtime: "bun" | "node", file: string, condition = true) {
  const command = runtime === "bun" ? process.execPath : "node";
  const flags = condition ? [CONDITION] : [];
  const run = spawnSync(command, [...flags, file, ...args], {
    cwd: directory,
    encoding: "utf8",
    env: environment(join(root, "config")),
  });
  const lines = run.stdout.trim().split("\n");
  return JSON.parse(lines[lines.length - 1] ?? "{}") as {
    state?: string;
    code?: string;
    cause?: string;
    installed?: boolean;
  };
}

function otherMachineBundle(directory: string) {
  const signed = mk(
    ["dev", "sign", "--json", "--product", "prod_dev", "--data-dir", join(directory, ".marquekey/prod_dev")],
    directory,
    join(root, "other-machine"),
  );
  expect(signed.status).toBe(0);
  return JSON.parse(signed.stdout).result.bundle as string;
}

describe("init leaves a TypeScript app that compiles and verifies against the local dev server", () => {
  for (const fixture of ["hono-bun", "next", "react-vite", "cli-bin"]) {
    test(fixture, () => {
      const directory = project(fixture);
      init(directory);
      typecheck(directory);
      pointAtLocalServer(directory, "src/license.ts");
      writeFileSync(join(directory, "src/probe.ts"), PROBE);
      writeFileSync(join(directory, "src/resolve.ts"), RESOLVE);
      expect(runProbe(directory, [licenseKey], "bun", "src/probe.ts")).toEqual({ state: "valid" });
      expect(runProbe(directory, [licenseKey], "bun", "src/probe.ts", false)).toEqual(NO_PUBLIC_KEY);
    });
  }

  test("hono-bun resolves license.dev.ts with the condition and license.nodev.ts without it", () => {
    const directory = project("hono-bun");
    init(directory);
    writeFileSync(join(directory, "src/resolve.ts"), RESOLVE);
    const resolve = (condition: boolean) =>
      spawnSync(process.execPath, [...(condition ? [CONDITION] : []), "src/resolve.ts"], {
        cwd: directory,
        encoding: "utf8",
      }).stdout.trim();
    expect(resolve(true)).toMatch(/src\/license\.dev\.ts$/);
    expect(resolve(false)).toMatch(/src\/license\.nodev\.ts$/);
  });

  test("a document signed by another machine's development root is unknown_root even with the condition forced", () => {
    const directory = project("cli-bin");
    init(directory);
    pointAtLocalServer(directory, "src/license.ts");
    writeFileSync(join(directory, "src/probe.ts"), PROBE);
    expect(runProbe(directory, [licenseKey], "bun", "src/probe.ts")).toEqual({ state: "valid" });
    const foreign = otherMachineBundle(directory);
    expect(runProbe(directory, ["", foreign], "bun", "src/probe.ts")).toEqual(UNKNOWN_ROOT);
  });

  test("express-tsc compiles to dist and resolves the compiled files with Node", () => {
    const directory = project("express-tsc");
    init(directory);
    pointAtLocalServer(directory, "src/license.ts");
    writeFileSync(join(directory, "src/probe.ts"), PROBE.replace('"./license"', '"./license.js"'));
    writeFileSync(join(directory, "src/resolve.ts"), RESOLVE);
    typecheck(directory, true);
    expect(runProbe(directory, [licenseKey], "node", "dist/probe.js")).toEqual({ state: "valid" });
    expect(runProbe(directory, [licenseKey], "node", "dist/probe.js", false)).toEqual(NO_PUBLIC_KEY);
    const resolve = (condition: boolean) =>
      spawnSync("node", [...(condition ? [CONDITION] : []), "dist/resolve.js"], {
        cwd: directory,
        encoding: "utf8",
      }).stdout.trim();
    expect(resolve(true)).toMatch(/dist\/license\.dev\.js$/);
    expect(resolve(false)).toMatch(/dist\/license\.nodev\.js$/);
    expect(readFileSync(join(directory, "dist/index.js"), "utf8")).toContain("requireFeature");
  });

  test("electron compiles", () => {
    const directory = project("electron");
    init(directory);
    typecheck(directory);
  });

  test("react-vite resolves license.dev.ts in dev mode and license.nodev.ts in production with Vite", () => {
    const directory = project("react-vite");
    init(directory);
    const vite = realpathSync(join(REPOSITORY, "apps/web/node_modules/vite/dist/node/index.js"));
    const resolve = (mode: string) =>
      spawnSync("node", [join(CLI_MODULE, "test/vite-resolve.mjs"), vite, directory, join(directory, "src/main.tsx")], {
        cwd: directory,
        encoding: "utf8",
        env: { ...process.env, NODE_ENV: mode },
      }).stdout.trim();
    expect(resolve("development")).toMatch(/src\/license\.dev\.ts$/);
    expect(resolve("production")).toMatch(/src\/license\.nodev\.ts$/);
  });
});

describe("init leaves a Go app that builds and verifies against the local dev server", () => {
  const GO_PROBE = `package main

import (
	"context"
	"os"
	"testing"
)

func TestProbe(t *testing.T) {
	lic, err := loadLicense(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if bundle := os.Getenv("PROBE_BUNDLE"); bundle != "" {
		err := lic.InstallBundle(bundle)
		if err == nil {
			t.Fatal("the foreign bundle was accepted")
		}
		if want := "unknown_root"; !contains(err.Error(), want) {
			t.Fatalf("got %v", err)
		}
		return
	}
	err = lic.Activate(context.Background(), os.Getenv("PROBE_KEY"))
	if os.Getenv("PROBE_EXPECT") == "rejected" {
		if err == nil || !contains(err.Error(), "PublicKeys") {
			t.Fatalf("a build without the tag accepted the development root: %v", err)
		}
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	if string(lic.State()) != "valid" {
		t.Fatalf("state %s", lic.State())
	}
}

func contains(text string, part string) bool {
	for index := 0; index+len(part) <= len(text); index++ {
		if text[index:index+len(part)] == part {
			return true
		}
	}
	return false
}
`;

  for (const fixture of ["go-server", "go-cli"]) {
    test(fixture, () => {
      const directory = project(fixture);
      const mod = join(directory, "go.mod");
      writeFileSync(mod, readFileSync(mod, "utf8").replaceAll("SDK_GO", SDK_GO));
      init(directory);
      pointAtLocalServer(directory, "license.go");
      writeFileSync(join(directory, "probe_test.go"), GO_PROBE);
      const go = (args: string[], env: Record<string, string>) =>
        spawnSync("go", args, {
          cwd: directory,
          encoding: "utf8",
          env: { ...process.env, GOFLAGS: "-mod=mod", ...env },
        });
      const built = go(["vet", "-tags", "marquekeydev", "./..."], {});
      expect(built.stderr).toBe("");
      expect(go(["build", "./..."], {}).status).toBe(0);
      const verified = go(["test", "-tags", "marquekeydev", "-run", "TestProbe", "./..."], { PROBE_KEY: licenseKey });
      expect(verified.stdout + verified.stderr).toContain("ok");
      const rejected = go(["test", "-run", "TestProbe", "./..."], { PROBE_KEY: licenseKey, PROBE_EXPECT: "rejected" });
      expect(rejected.stdout + rejected.stderr).toContain("ok");
      const foreign = otherMachineBundle(directory);
      const foreignRun = go(["test", "-tags", "marquekeydev", "-run", "TestProbe", "./..."], {
        PROBE_KEY: licenseKey,
        PROBE_BUNDLE: foreign,
      });
      expect(foreignRun.stdout + foreignRun.stderr).toContain("ok");
    });
  }
});
