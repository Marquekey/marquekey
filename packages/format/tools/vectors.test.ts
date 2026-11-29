import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPIRED_REASONS, VERIFIER_ERRORS } from "../src/verifier-errors.ts";
import type { Vector } from "./vectors.cases.ts";
import { VECTORS_DIR, writeVectors } from "./vectors.gen.ts";
import { compareText, compositeSeedOf, hexOf } from "./vectors.keys.ts";
import { runVectors } from "./vectors.run.ts";

const KINDS = ["bundle", "request", "canon", "revocation", "composite"];
const CATEGORIES = ["valid", "grace", "expired", "errors", "requests", "revocation", "artifacts", "composite"];

async function readTree(directory: string): Promise<Map<string, Buffer>> {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  const entries = await Promise.all(
    files.map(async (entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path.slice(directory.length + 1), await readFile(path)] as const;
    }),
  );
  return new Map(entries.sort(([a], [b]) => compareText(a, b)));
}

async function generateInto(): Promise<Map<string, Buffer>> {
  const directory = await mkdtemp(join(tmpdir(), "marquekey-vectors-"));
  try {
    await writeVectors(directory);
    return await readTree(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function committedVectors(): Promise<Vector[]> {
  const index = JSON.parse(await readFile(join(VECTORS_DIR, "index.json"), "utf8")) as { vectors: { file: string }[] };
  return Promise.all(
    index.vectors.map(async ({ file }) => JSON.parse(await readFile(join(VECTORS_DIR, file), "utf8")) as Vector),
  );
}

test("regenerating twice writes the same bytes and they match the committed vectors", async () => {
  const first = await generateInto();
  const second = await generateInto();
  const committed = await readTree(VECTORS_DIR);
  expect([...first.keys()]).toEqual([...committed.keys()]);
  expect([...second.keys()]).toEqual([...committed.keys()]);
  for (const [file, content] of committed) {
    expect(first.get(file)?.equals(content)).toBe(true);
    expect(second.get(file)?.equals(content)).toBe(true);
  }
}, 60_000);

test("every key in keys.json comes from SHA-256 of the vectors prefix, its name and the half it seeds", async () => {
  const { keys } = JSON.parse(await readFile(join(VECTORS_DIR, "keys.json"), "utf8")) as {
    keys: { name: string; seed: string }[];
  };
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) {
    expect(key.seed).toBe(hexOf(await compositeSeedOf(key.name)));
  }
});

test("every committed vector gives its expected result through the public verify builds", async () => {
  const reports = await runVectors(await committedVectors());
  const failures = reports
    .filter((report) => !report.passed)
    .map(
      (report) => `${report.id}: expected ${JSON.stringify(report.expected)}, got ${JSON.stringify(report.outcome)}`,
    );
  expect(failures).toEqual([]);
  expect(reports.length).toBeGreaterThan(0);
}, 60_000);

test("every verifier error, expired reason, kind and category has at least one vector", async () => {
  const vectors = await committedVectors();
  const codes = new Set(vectors.map(({ expected }) => ("code" in expected ? expected.code : undefined)));
  const reasons = new Set(vectors.map(({ expected }) => ("reason" in expected ? expected.reason : undefined)));
  expect(VERIFIER_ERRORS.filter((code) => !codes.has(code))).toEqual([]);
  expect(EXPIRED_REASONS.filter((reason) => !reasons.has(reason))).toEqual([]);
  expect(KINDS.filter((kind) => !vectors.some((vector) => vector.kind === kind))).toEqual([]);
  expect(CATEGORIES.filter((category) => !vectors.some(({ id }) => id.startsWith(`${category}/`)))).toEqual([]);
});

test("fabricated vectors carry their construction recipe", async () => {
  const fabricated = (await committedVectors()).filter((vector) => vector.fabricated === true);
  expect(fabricated.length).toBeGreaterThan(0);
  expect(fabricated.filter((vector) => typeof vector.recipe !== "string" || vector.recipe === "")).toEqual([]);
});
