import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filesWithBrandName } from "./whitelabel-checks.ts";

test("finds the brand name in any case and ignores source maps", async () => {
  const dir = await mkdtemp(join(tmpdir(), "whitelabel-fixture-"));
  try {
    await mkdir(join(dir, "assets"));
    await writeFile(join(dir, "index.html"), "<title>Powered by MARQUEKEY</title>");
    await writeFile(join(dir, "assets", "clean.js"), "console.log('store')");
    await writeFile(join(dir, "assets", "app.js.map"), "marquekey");
    expect(filesWithBrandName(dir)).toEqual(["index.html"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reports nothing for a clean build", async () => {
  const dir = await mkdtemp(join(tmpdir(), "whitelabel-fixture-"));
  try {
    await writeFile(join(dir, "index.html"), "<title>Store</title>");
    expect(filesWithBrandName(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
