import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const IMPORT_SPECIFIER = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
const SOURCE_DIR = dirname(fileURLToPath(import.meta.url));
const SCHEMAS_ENTRY = "schemas.ts";
const ZOD_FREE_ENTRIES = ["verify.ts", "verify.dev-root.ts", "sign.ts", "verifier-errors.ts"];
const MLDSA_IMPORT = "#mldsa";
const MLDSA_VARIANTS = ["mldsa.browser.ts", "mldsa.webcrypto.ts"];
const NOBLE_MLDSA = "@noble/post-quantum/ml-dsa.js";

function isRelative(specifier: string): boolean {
  return specifier.startsWith("./") || specifier.startsWith("../");
}

function mayImportZod(file: string): boolean {
  return file === SCHEMAS_ENTRY || file.startsWith("documents/");
}

function mayImportNoble(file: string, specifier: string): boolean {
  return file === "mldsa.browser.ts" && specifier === NOBLE_MLDSA;
}

async function importsOf(file: string): Promise<string[]> {
  const source = await readFile(join(SOURCE_DIR, file), "utf8");
  return [...source.matchAll(IMPORT_SPECIFIER)].map(([, specifier = ""]) => specifier);
}

test("only documents/ and the ./schemas entry import zod, only the browser ML-DSA variant imports noble; no other package", async () => {
  const files = (await readdir(SOURCE_DIR, { recursive: true })).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.startsWith("testing"),
  );
  const offenders: string[] = [];
  for (const file of files) {
    for (const specifier of await importsOf(file)) {
      const isAllowed =
        isRelative(specifier) ||
        specifier === MLDSA_IMPORT ||
        mayImportNoble(file, specifier) ||
        (specifier === "zod" && mayImportZod(file));
      if (!isAllowed) {
        offenders.push(`${file} -> ${specifier}`);
      }
    }
  }
  expect(offenders).toEqual([]);
  const manifest = JSON.parse(await readFile(join(SOURCE_DIR, "../package.json"), "utf8")) as {
    dependencies: Record<string, string>;
    imports: Record<string, Record<string, string>>;
  };
  expect(manifest.imports).toEqual({
    [MLDSA_IMPORT]: { browser: "./src/mldsa.browser.ts", default: "./src/mldsa.webcrypto.ts" },
  });
  expect(manifest.dependencies).toEqual({ "@noble/post-quantum": "0.5.4", zod: "4.6.7" });
});

test("the ./verify, ./sign and ./verifier-errors entries never reach zod, documents/ or any package but noble in the browser", async () => {
  const pending = [...ZOD_FREE_ENTRIES];
  const visited = new Set<string>();
  const offenders: string[] = [];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (visited.has(file)) {
      continue;
    }
    visited.add(file);
    if (mayImportZod(file)) {
      offenders.push(file);
    }
    for (const specifier of await importsOf(file)) {
      if (isRelative(specifier)) {
        pending.push(normalize(join(dirname(file), specifier)));
        continue;
      }
      if (specifier === MLDSA_IMPORT) {
        pending.push(...MLDSA_VARIANTS);
        continue;
      }
      if (mayImportNoble(file, specifier)) {
        continue;
      }
      offenders.push(`${file} -> ${specifier}`);
    }
  }
  expect(offenders).toEqual([]);
  expect(visited.has("verifier.ts")).toBe(true);
  expect(visited.has("requests.ts")).toBe(true);
});
