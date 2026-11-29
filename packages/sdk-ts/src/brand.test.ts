import { beforeAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadContracts } from "./contracts.ts";
import { MarquekeyError } from "./errors.ts";
import { createMarquekey } from "./marquekey.ts";
import { encodeState, newIdentity } from "./state.ts";
import { memoryStorage } from "./storage.ts";
import type { LicenseStorage } from "./types.ts";
import type { SdkWarning } from "./warnings.ts";

const VECTORS = join(import.meta.dir, "../../format/vectors/brand");

interface BrandVector {
  id: string;
  input: {
    bundle: string;
    product: string;
    roots: string[];
    now: number;
    revokedIssuers: string[];
    revocations: Record<string, { seq: number; token: string }>;
    assets: Record<string, string>;
  };
  expected: {
    verifier: { warnings?: string[] };
    sdk: {
      result: "valid" | "error";
      code?: string;
      cause?: string;
      sub?: string;
      ver?: number;
      brand?: unknown;
      assets?: number;
    };
  };
}

const marquekey = createMarquekey({ devRootAllowed: false });

function assetsOf(assets: Record<string, string>): Record<string, Uint8Array> {
  return Object.fromEntries(Object.entries(assets).map(([path, text]) => [path, Buffer.from(text, "base64url")]));
}

async function vectors(): Promise<BrandVector[]> {
  const index = JSON.parse(await readFile(join(VECTORS, "index.json"), "utf8")) as { vectors: { file: string }[] };
  return Promise.all(
    index.vectors.map(async ({ file }) => JSON.parse(await readFile(join(VECTORS, file), "utf8")) as BrandVector),
  );
}

async function storageWith(product: string, revocations: BrandVector["input"]["revocations"]): Promise<LicenseStorage> {
  const storage = memoryStorage();
  const identity = await newIdentity();
  const memory = { maxIat: 0, maxIatBySub: {} };
  await storage.write({ version: 1, data: encodeState({ product, identity, epoch: 0, memory, revocations }) });
  return storage;
}

async function run(vector: BrandVector, warnings: SdkWarning[] = []) {
  const { bundle, product, roots, now, revokedIssuers, revocations, assets } = vector.input;
  return marquekey.verifyBrand(bundle, {
    product,
    publicKey: roots,
    revokedIssuers,
    clock: () => now * 1000,
    storage: await storageWith(vector.input.product, revocations),
    onWarning: (warning) => warnings.push(warning),
    assets: assetsOf(assets),
  });
}

beforeAll(async () => {
  await loadContracts();
});

describe("Marquekey.verifyBrand with the shared vectors (07 5.3.3)", () => {
  test("there are vectors to run", async () => {
    expect((await vectors()).length).toBeGreaterThanOrEqual(30);
  });

  for (const outcome of ["valid", "error"] as const) {
    test(`every ${outcome} vector gives its exact result`, async () => {
      for (const vector of (await vectors()).filter(({ expected }) => expected.sdk.result === outcome)) {
        const { sdk, verifier } = vector.expected;
        if (outcome === "valid") {
          const warnings: SdkWarning[] = [];
          const claims = await run(vector, warnings);
          expect({ id: vector.id, sub: claims.sub, ver: claims.ver, brand: claims.brand }).toEqual({
            id: vector.id,
            sub: sdk.sub ?? "",
            ver: sdk.ver ?? 0,
            brand: sdk.brand as typeof claims.brand,
          });
          expect(claims.assets).toHaveLength(sdk.assets ?? -1);
          expect(warnings.map(({ code }) => code) as string[]).toEqual(verifier.warnings ?? []);
        } else {
          const failure = await run(vector).catch((error: unknown) => error);
          expect(failure).toBeInstanceOf(MarquekeyError);
          const { code, cause } = failure as MarquekeyError;
          expect({ id: vector.id, code, cause }).toEqual({ id: vector.id, code: sdk.code ?? "", cause: sdk.cause });
        }
      }
    });
  }
});

describe("Marquekey.verifyBrand options", () => {
  async function validVector(): Promise<BrandVector> {
    const vector = (await vectors()).find(({ id }) => id === "valid");
    if (vector === undefined) {
      throw new Error("no valid vector");
    }
    return vector;
  }

  test("a single publicKey works like a list and an empty storage has no lists", async () => {
    const vector = await validVector();
    const { bundle, product, roots, now, assets } = vector.input;
    const claims = await marquekey.verifyBrand(bundle, {
      product,
      publicKey: roots[0] ?? "",
      clock: () => now * 1000,
      storage: memoryStorage(),
      assets: assetsOf(assets),
    });
    expect(claims.sub).toBe(vector.expected.sdk.sub ?? "");
  });

  test("it only reads the storage", async () => {
    const vector = await validVector();
    const storage = await storageWith(vector.input.product, {});
    const before = await storage.read();
    const { bundle, product, roots, now, assets } = vector.input;
    await marquekey.verifyBrand(bundle, {
      product,
      publicKey: roots,
      clock: () => now * 1000,
      storage,
      assets: assetsOf(assets),
    });
    expect(await storage.read()).toEqual(before);
  });

  test("a saved state of another product and bad assets are invalid_config", async () => {
    const vector = await validVector();
    const { bundle, product, roots, now } = vector.input;
    const options = { product, publicKey: roots, clock: () => now * 1000 };
    const otherState = marquekey.verifyBrand(bundle, {
      ...options,
      storage: await storageWith("prod_someone_else", {}),
      assets: {},
    });
    await expect(otherState).rejects.toMatchObject({ code: "invalid_config" });
    const badAssets = marquekey.verifyBrand(bundle, {
      ...options,
      storage: memoryStorage(),
      assets: { "logo.png": "text" as unknown as Uint8Array },
    });
    await expect(badAssets).rejects.toMatchObject({ code: "invalid_config" });
  });
});
