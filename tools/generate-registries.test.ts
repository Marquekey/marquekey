import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  compareSources,
  featuresOfKind,
  REGISTRY_KINDS,
  renderAll,
  renderRegistry,
  staleRegistries,
} from "./generate-registries.ts";

const errorsKind = () => {
  const kind = REGISTRY_KINDS.find((candidate) => candidate.suffix === "errors");
  assert.ok(kind);
  return kind;
};

test("each feature file of a kind is spread into the registry, sorted, with its import", () => {
  const files = [
    "packages/platform/src/trust/trust.errors.ts",
    "packages/platform/src/auth/auth.errors.ts",
    "packages/platform/src/auth/auth.events.ts",
    "packages/platform/src/auth/other.errors.ts",
  ];
  assert.deepEqual(featuresOfKind(files, "errors"), ["trust", "auth"]);
  const rendered = renderRegistry(errorsKind(), featuresOfKind(files, "errors"));
  assert.match(rendered, /import \{ ERRORS as auth \} from "\.\/auth\/auth\.errors\.ts";/);
  assert.ok(rendered.indexOf("...auth,") < rendered.indexOf("...trust,"));
  assert.match(renderRegistry(errorsKind(), []), /export const ERRORS = \{\} as const/);
  assert.equal(Object.keys(renderAll(files)).length, REGISTRY_KINDS.length);
});

test("a feature file without its regenerated registry makes the registry stale", async () => {
  const dir = await mkdtemp(join(tmpdir(), "generate-registries-"));
  try {
    const write = async (file: string, content: string) => {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), content);
    };
    for (const [path, content] of Object.entries(renderAll([]))) {
      await write(path, content);
    }
    assert.deepEqual(staleRegistries(dir), []);
    await write("packages/platform/src/a/a.errors.ts", "export const ERRORS = {};\n");
    assert.deepEqual(staleRegistries(dir), ["packages/platform/src/errors.ts"]);
    const files = ["packages/platform/src/a/a.errors.ts"];
    await write("packages/platform/src/errors.ts", renderAll(files)["packages/platform/src/errors.ts"] ?? "");
    assert.deepEqual(staleRegistries(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a feature whose name extends another sorts after it, as Biome orders the imports", () => {
  assert.equal(
    compareSources("./instance/instance.settings.ts", "./instance-backups/instance-backups.settings.ts"),
    -1,
  );
  assert.equal(compareSources("./auth/auth.settings.ts", "./instance/instance.settings.ts"), -1);
});
