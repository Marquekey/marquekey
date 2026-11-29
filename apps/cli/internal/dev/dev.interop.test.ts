import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateSigningKey } from "../../../../packages/format/src/composite.ts";
import { encodePublicKey, thumbprint } from "../../../../packages/format/src/sign.ts";
import { verifyBundle } from "../../../../packages/format/src/verify.dev-root.ts";
import { verifyBundle as verifyBundleDefault } from "../../../../packages/format/src/verify.ts";

const CLI_MODULE = fileURLToPath(new URL("../..", import.meta.url));
const PRODUCT = "prod_interop";

interface Signed {
  bundle: string;
  devPublicKey: string;
  graceUntil: number;
}

let directory = "";
let binary = "";
let instance = "";

async function randomPublicKey(): Promise<Uint8Array> {
  return new Uint8Array(Buffer.from((await generateSigningKey()).publicKey, "base64url"));
}

function sign(config: string, ...args: string[]): Signed {
  const run = spawnSync(binary, ["dev", "sign", "--json", "--product", PRODUCT, "--instance", instance, ...args], {
    encoding: "utf8",
    env: { ...process.env, XDG_CONFIG_HOME: config, NO_COLOR: "1" },
  });
  if (run.status !== 0) {
    throw new Error(`dev sign failed (${run.status}): ${run.stdout}${run.stderr}`);
  }
  return JSON.parse(run.stdout).result as Signed;
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "marquekey-dev-interop-"));
  binary = join(directory, "marquekey");
  const built = spawnSync("go", ["build", "-o", binary, "./cmd/marquekey"], { cwd: CLI_MODULE, encoding: "utf8" });
  if (built.status !== 0) {
    throw new Error(`go build failed: ${built.stderr}`);
  }
  instance = await thumbprint(await randomPublicKey());
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("a bundle from dev sign in the TypeScript verifier", () => {
  test("verifies only with its devRoot in the development build", async () => {
    const config = join(directory, "machine-a");
    const signed = sign(config, "--features", "sso,audit", "--limit", "seats=10", "--meta", '{"tier":"gold"}');
    const testRoot = encodePublicKey("test", await randomPublicKey());
    const result = await verifyBundle(signed.bundle, {
      product: PRODUCT,
      roots: [testRoot],
      devRoot: signed.devPublicKey,
      instance,
    });
    expect(result.state).toEqual({ result: "valid" });
    expect([...result.features].sort()).toEqual(["audit", "sso"]);
    expect(result.limits).toEqual({ seats: 10 });
    expect(result.license.mod).toBe("dev");

    const ignored = verifyBundleDefault(signed.bundle, {
      product: PRODUCT,
      roots: [testRoot],
      devRoot: signed.devPublicKey,
      instance,
    });
    await expect(ignored).rejects.toMatchObject({ code: "unknown_root" });
  });

  test("gives unknown_root, never mode_mismatch, with test, live or another machine's dev root", async () => {
    const signed = sign(join(directory, "machine-a"));
    const other = sign(join(directory, "machine-b"));
    for (const mode of ["test", "live"] as const) {
      const roots = [encodePublicKey(mode, await randomPublicKey())];
      for (const verify of [verifyBundle, verifyBundleDefault]) {
        await expect(verify(signed.bundle, { product: PRODUCT, roots, instance })).rejects.toMatchObject({
          code: "unknown_root",
        });
      }
      await expect(
        verifyBundle(signed.bundle, { product: PRODUCT, roots, devRoot: other.devPublicKey, instance }),
      ).rejects.toMatchObject({ code: "unknown_root" });
    }
  });

  test("--state grace and --state expired give those states", async () => {
    const roots = [encodePublicKey("live", await randomPublicKey())];
    for (const state of ["grace", "expired"] as const) {
      const signed = sign(join(directory, "machine-a"), "--state", state);
      const result = await verifyBundle(signed.bundle, {
        product: PRODUCT,
        roots,
        devRoot: signed.devPublicKey,
        instance,
      });
      expect(result.state).toMatchObject({ result: state });
      expect(result.graceUntil).toBe(signed.graceUntil);
    }
  });
});
