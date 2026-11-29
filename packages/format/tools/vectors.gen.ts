import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildVectors } from "./vectors.cases.ts";
import { completeExpected } from "./vectors.complete.ts";
import { generateCompositeVectors } from "./vectors.composite.ts";
import { compareText, deriveVectorKeys, describeKeys } from "./vectors.keys.ts";
import type { Vector } from "./vectors.model.ts";

export const VECTORS_DIR = join(import.meta.dirname, "../vectors/v1");

function serialize(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function generateVectors(): Promise<Map<string, string>> {
  const keys = await deriveVectorKeys();
  const built = await buildVectors(keys);
  const composite = await generateCompositeVectors();
  const completed = await Promise.all(built.map(completeExpected));
  const vectors: Vector[] = [...completed, ...composite.vectors].sort((a, b) => compareText(a.id, b.id));
  const files = new Map<string, string>();
  for (const vector of vectors) {
    files.set(`${vector.id}.json`, serialize(vector));
  }
  const index = vectors.map(({ id, kind, build, fabricated, recipe, expected }) => ({
    id,
    category: id.slice(0, id.indexOf("/")),
    kind,
    file: `${id}.json`,
    build,
    fabricated,
    recipe,
    expected:
      expected.result === "error"
        ? expected
        : { result: expected.result, reason: "reason" in expected ? expected.reason : undefined },
  }));
  files.set("index.json", serialize({ version: "v1", vectors: index }));
  files.set("keys.json", serialize(describeKeys(keys)));
  files.set("composite/keys.json", serialize(composite.keys));
  return files;
}

export async function writeVectors(directory: string): Promise<void> {
  const files = await generateVectors();
  await rm(directory, { recursive: true, force: true });
  for (const [file, content] of files) {
    await mkdir(dirname(join(directory, file)), { recursive: true });
    await writeFile(join(directory, file), content);
  }
}

if (import.meta.main) {
  await writeVectors(VECTORS_DIR);
  console.log(`vectors: wrote ${VECTORS_DIR}`);
}
