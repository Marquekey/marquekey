import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

const IMPORT_SPECIFIER = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
const SOURCE_ROOT = import.meta.dir;

function isAllowed(file: string, specifier: string): boolean {
  if (specifier === "zod") {
    return true;
  }
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    return false;
  }
  const target = relative(SOURCE_ROOT, join(SOURCE_ROOT, dirname(file), specifier));
  return target !== "" && !target.startsWith(`..${sep}`) && target !== "..";
}

function forbiddenImports(file: string, source: string): string[] {
  return [...source.matchAll(IMPORT_SPECIFIER)]
    .map((match) => match[1] ?? "")
    .filter((specifier) => !isAllowed(file, specifier));
}

test("only zod and relative imports inside contracts/src are allowed", () => {
  expect(forbiddenImports("primitives.ts", 'import { IDS } from "@marquekey/platform/ids";')).toHaveLength(1);
  expect(forbiddenImports("primitives.ts", "import type { Db } from '@marquekey/db';")).toHaveLength(1);
  expect(forbiddenImports("primitives.ts", 'import { readFile } from "node:fs";')).toHaveLength(1);
  expect(forbiddenImports("primitives.ts", 'import { createHash } from "crypto";')).toHaveLength(1);
  expect(forbiddenImports("primitives.ts", 'import { x } from "../package.json";')).toHaveLength(1);
  expect(forbiddenImports("instance/common.ts", 'export { x } from "../../../platform/src/ids.ts";')).toHaveLength(1);
  expect(forbiddenImports("instance/common.ts", 'const m = await import("../../src/x.ts");')).toHaveLength(0);
  expect(forbiddenImports("instance/common.ts", 'import { y } from "../../../format/src/limits.ts";')).toHaveLength(1);
  expect(forbiddenImports("instance/common.ts", 'import { z } from "../primitives.ts";')).toHaveLength(0);
  expect(forbiddenImports("instance/common.ts", 'import { z } from "./leases.ts";')).toHaveLength(0);
  expect(forbiddenImports("primitives.ts", 'import { z } from "zod";')).toHaveLength(0);
});

test("contracts only depends on zod and imports nothing outside its own sources", async () => {
  const files = (await readdir(SOURCE_ROOT, { recursive: true })).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
  );
  const offenders: string[] = [];
  for (const file of files) {
    for (const specifier of forbiddenImports(file, await readFile(join(SOURCE_ROOT, file), "utf8"))) {
      offenders.push(`${file} -> ${specifier}`);
    }
  }
  expect(offenders).toEqual([]);
  const manifest = JSON.parse(await readFile(join(SOURCE_ROOT, "../package.json"), "utf8")) as {
    dependencies: Record<string, string>;
  };
  expect(manifest.dependencies).toEqual({ zod: "4.6.7" });
});
