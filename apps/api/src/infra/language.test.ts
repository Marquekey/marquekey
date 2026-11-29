import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const REPO = join(import.meta.dir, "../../../..");
const SCANNED = ["apps/api/src", "packages/db/src"];
const LOCALE_DATA = new Set(["apps/api/src/store/store.seed.ts"]);
const SPANISH = /[áéíóúñ¿¡]|\b(licencias|cliente|clave|contraseña|usuario|soporte|vence|ahora)\b/i;

test("product code is English only", async () => {
  const dirs = await Promise.all(SCANNED.map((d) => readdir(join(REPO, d), { withFileTypes: true, recursive: true })));
  const files = dirs
    .flat()
    .filter((e) => e.isFile() && e.name !== "language.test.ts" && e.name !== "i18n.test.ts")
    .map((e) => join(e.parentPath, e.name))
    .filter((file) => !LOCALE_DATA.has(file.slice(REPO.length + 1)));
  const offenders: string[] = [];
  for (const file of files) {
    const lines = (await readFile(file, "utf8")).split("\n");
    lines.forEach((line, i) => {
      if (SPANISH.test(line)) {
        offenders.push(`${file.slice(REPO.length + 1)}:${i + 1}`);
      }
    });
  }
  expect(files.length).toBeGreaterThan(10);
  expect(offenders).toEqual([]);
});
