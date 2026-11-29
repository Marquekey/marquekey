import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { FormatError } from "../src/verifier-errors.ts";
import { verifyBrandBundle } from "../src/verify.ts";
import { BRAND_VECTORS_DIR, type BrandVector, generateBrandVectors } from "./vectors.brand.ts";

const REQUIRED = [
  "valid",
  "asset-altered",
  "issuer-without-brand-sign",
  "expired",
  "other-root",
  "revoked-stored",
  "revoked-static",
];

interface KeyEntry {
  name: string;
  seed: string;
  pub: string;
  kid: string;
}

async function committedVectors(): Promise<BrandVector[]> {
  const index = JSON.parse(await readFile(join(BRAND_VECTORS_DIR, "index.json"), "utf8")) as {
    vectors: { file: string }[];
  };
  return Promise.all(
    index.vectors.map(
      async ({ file }) => JSON.parse(await readFile(join(BRAND_VECTORS_DIR, file), "utf8")) as BrandVector,
    ),
  );
}

async function keysOf(path: string): Promise<KeyEntry[]> {
  return (JSON.parse(await readFile(path, "utf8")) as { keys: KeyEntry[] }).keys;
}

function outcomeOf(vector: BrandVector): Promise<unknown> {
  const { bundle, assets: _assets, ...options } = vector.input;
  return verifyBrandBundle(bundle, options).then(
    ({ state, warnings }) =>
      state.result === "expired"
        ? { result: state.result, reason: state.reason, warnings }
        : { result: state.result, warnings },
    (error: unknown) => {
      if (!(error instanceof FormatError)) {
        throw error;
      }
      return { result: "error", code: error.code };
    },
  );
}

describe("brand vectors (07 5.3.3)", () => {
  test("the committed files are what the generator writes", async () => {
    const generated = await generateBrandVectors();
    const committed = (await readdir(BRAND_VECTORS_DIR)).sort();
    expect(committed).toEqual([...generated.keys()].sort());
    for (const [file, content] of generated) {
      expect({ file, content: await readFile(join(BRAND_VECTORS_DIR, file), "utf8") }).toEqual({ file, content });
    }
  });

  test("every case the task names is there", async () => {
    const ids = new Set((await committedVectors()).map((vector) => vector.id));
    expect(REQUIRED.filter((id) => !ids.has(id))).toEqual([]);
  });

  test("each vector gives its exact verifier outcome", async () => {
    for (const vector of await committedVectors()) {
      expect({ id: vector.id, outcome: await outcomeOf(vector) }).toEqual({
        id: vector.id,
        outcome: vector.expected.verifier,
      });
    }
  });

  test("the keys are their own: no key is shared with the v1 vectors or between test and live", async () => {
    const own = await keysOf(join(BRAND_VECTORS_DIR, "keys.json"));
    const v1 = await keysOf(join(BRAND_VECTORS_DIR, "../v1/keys.json"));
    const known = new Set(v1.flatMap((key) => [key.seed, key.pub, key.kid]));
    expect(own.flatMap((key) => [key.seed, key.pub, key.kid]).filter((value) => known.has(value))).toEqual([]);
    expect(new Set(own.map((key) => key.pub)).size).toBe(own.length);
  });
});
