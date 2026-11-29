import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RUNTIME_WITHOUT_MLDSA_NEXT_STEP } from "@marquekey/format/verify";
import { Marquekey } from "./index.ts";
import { LICENSE_KEY, PRODUCT, START, startFakeServer } from "./testing/fixtures.ts";
import type { FakeServer } from "./testing/server.ts";

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const VECTORS = join(PACKAGE_DIR, "../format/vectors/v1");
const RUNS_DOCKER = process.env.MARQUEKEY_DOCKER_RUNTIMES === "1";
const WITHOUT_MLDSA = {
  code: "invalid_config",
  cause: "runtime_without_mldsa",
  nextStep: RUNTIME_WITHOUT_MLDSA_NEXT_STEP,
  message: "The SDK configuration is invalid (runtime)",
};
const clock = () => START * 1000;

let server: FakeServer;
let work: string;
let storageDir: string;
let stored: string;

function run(command: string, args: string[]): string {
  return execFileSync(command, args, { cwd: PACKAGE_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function buildForNode(entry: string, name: string): string {
  const outfile = join(work, name);
  run("bun", ["build", `src/testing/${entry}`, "--target=node", "--format=esm", `--outfile=${outfile}`]);
  return outfile;
}

function inNode(image: string, script: string, args: string[], mounts: string[] = []): string {
  const volumes = [`${work}:/work`, ...mounts].flatMap((mount) => ["-v", mount]);
  return run("docker", ["run", "--rm", ...volumes, image, "node", `/work/${script}`, ...args]);
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "marquekey-mldsa-"));
  storageDir = join(work, "storage");
  server = await startFakeServer(clock);
  const license = await Marquekey.load({
    product: PRODUCT,
    publicKey: server.publicKey,
    server: server.url,
    storage: Marquekey.fileStorage(storageDir),
    autoRefresh: false,
    clock,
  });
  await license.activate(LICENSE_KEY);
  license.close();
  stored = await readFile(join(storageDir, "license.json"), "utf8");
});

afterAll(async () => {
  await server.close();
  await rm(work, { recursive: true, force: true });
});

async function expectStoredLicenseKept(): Promise<void> {
  expect(await readFile(join(storageDir, "license.json"), "utf8")).toBe(stored);
  const license = await Marquekey.load({
    product: PRODUCT,
    publicKey: server.publicKey,
    storage: Marquekey.fileStorage(storageDir),
    autoRefresh: false,
    clock,
  });
  expect(license.state).toBe("valid");
  license.close();
}

describe("a runtime without ML-DSA-65 fails at configuration (PQ 6.12, test 16)", () => {
  test("simulated in Bun: load and trialAvailable give invalid_config and the stored license is untouched", async () => {
    const output = run("bun", [
      "--preload",
      "./src/testing/without-mldsa.ts",
      "src/testing/without-mldsa-check.ts",
      storageDir,
      PRODUCT,
      server.publicKey,
    ]);
    expect(JSON.parse(output)).toEqual({ runtime: "bun", outcomes: [WITHOUT_MLDSA, WITHOUT_MLDSA] });
    await expectStoredLicenseKept();
  });

  test.skipIf(!RUNS_DOCKER)(
    "Node 22: the built SDK gives invalid_config and the stored license is untouched",
    async () => {
      buildForNode("without-mldsa-check.ts", "without-mldsa.mjs");
      const output = inNode(
        "node:22-alpine",
        "without-mldsa.mjs",
        ["/storage", PRODUCT, server.publicKey],
        [`${storageDir}:/storage`],
      );
      const parsed = JSON.parse(output) as { runtime: string; outcomes: unknown[] };
      expect(parsed.runtime).toStartWith("v22.");
      expect(parsed.outcomes).toEqual([WITHOUT_MLDSA, WITHOUT_MLDSA]);
      await expectStoredLicenseKept();
    },
    300_000,
  );
});

describe("Node 24.7 is the floor (PQ S7, test 17)", () => {
  test("the license vectors verify through the SDK in Bun", () => {
    const report = JSON.parse(run("bun", ["src/testing/vectors-check.ts", VECTORS]));
    expect(report.failed).toEqual([]);
    expect(report.checked).toBeGreaterThan(100);
  });

  test.skipIf(!RUNS_DOCKER)(
    "Node 24.7.0: the built SDK verifies every license vector and runs activation, refresh and deactivation",
    () => {
      buildForNode("vectors-check.ts", "vectors.mjs");
      buildForNode("runtime-check.ts", "runtime.mjs");
      const vectors = JSON.parse(inNode("node:24.7.0-alpine", "vectors.mjs", ["/vectors"], [`${VECTORS}:/vectors:ro`]));
      expect(vectors.failed).toEqual([]);
      expect(vectors.checked).toBeGreaterThan(100);
      const flow = JSON.parse(inNode("node:24.7.0-alpine", "runtime.mjs", [])) as unknown[];
      expect(flow.slice(0, 4)).toEqual(["valid", true, "valid", 25]);
      expect(flow).toContain("trial");
    },
    600_000,
  );
});
