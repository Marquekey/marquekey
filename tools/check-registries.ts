import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { listFiles, repositoryRoot } from "./files.ts";
import { staleRegistries } from "./generate-registries.ts";
import { REGISTRY_RULES, type Registry, runRegistryChecks } from "./registry-checks.ts";

const PLATFORM = "packages/platform/src";
const SOURCE_FILE = /^(apps|packages)\/[^/]+\/src\/.+\.tsx?$/;
const TEST_FILE = /\.(test|test-[a-z]+|spec)\.tsx?$/;

async function loadRegistry(root: string, file: string): Promise<Registry> {
  const path = join(root, PLATFORM, `${file}.ts`);
  const exported = file.toUpperCase().replaceAll("-", "_");
  const registry = ((await import(path)) as Record<string, unknown>)[exported];
  if (typeof registry !== "object" || registry === null) {
    throw new Error(`${path} must export ${exported} as an object`);
  }
  return registry as Registry;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { root: { type: "string", default: repositoryRoot() } } });
  const root = values.root;
  const files = listFiles(root).filter(
    (file) => SOURCE_FILE.test(file) && !TEST_FILE.test(file) && !file.startsWith(`${PLATFORM}/`),
  );
  if (files.length === 0) {
    console.error(`check-registries: no source files found under ${root}`);
    process.exit(1);
  }
  const sources = Object.fromEntries(files.map((file) => [file, readFileSync(join(root, file), "utf8")]));
  const names = [...REGISTRY_RULES.map((rule) => rule.file), "id-prefixes"];
  const registries = Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await loadRegistry(root, name)])),
  );
  const results = [
    ...runRegistryChecks(registries, sources),
    {
      check: "generate-registries",
      problems: staleRegistries(root).map((path) => `${path} is out of date; run \`bun tools/generate-registries.ts\``),
    },
  ];
  for (const { check, problems } of results) {
    for (const problem of problems) {
      console.error(`${check}: ${problem}`);
    }
  }
  const failed = results.filter((result) => result.problems.length > 0);
  if (failed.length > 0) {
    process.exit(1);
  }
  console.log(`registries: ${results.map((result) => result.check).join(", ")} passed over ${files.length} files`);
}
