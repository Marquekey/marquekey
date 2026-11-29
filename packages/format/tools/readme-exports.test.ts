import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

function exportsOf(path: string): string[] {
  const source = read(path);
  const names: string[] = [];
  for (const [, list = ""] of source.matchAll(/export (?:type )?\{([^}]*)\}/g)) {
    for (const item of list.split(",")) {
      const name = item
        .trim()
        .replace(/^type /, "")
        .split(/\s+as\s+/)
        .at(-1);
      if (name) {
        names.push(name);
      }
    }
  }
  for (const [, name = ""] of source.matchAll(/export (?:async )?(?:function|const|class|interface|type) (\w+)/g)) {
    names.push(name);
  }
  for (const [, target = ""] of source.matchAll(/export \* from "(\.[^"]+)"/g)) {
    names.push(...exportsOf(join(dirname(path), target)));
  }
  return names;
}

function rowsOf(readme: string, entry: string): string {
  return readme
    .split("\n")
    .filter((line) => line.startsWith(`| \`${entry}\` |`))
    .join("\n");
}

function isNamed(rows: string, name: string): boolean {
  const patterns = [...rows.matchAll(/`([A-Za-z]+\*[A-Za-z]*)`/g)].map(
    ([, pattern = ""]) => new RegExp(`^${pattern.replace("*", "\\w*")}$`),
  );
  return rows.includes(`\`${name}\``) || patterns.some((pattern) => pattern.test(name));
}

describe("the README lists every export of /verify and /sign", () => {
  const readme = read("README.md");

  test.each([
    ["/verify", "src/verify.ts"],
    ["/sign", "src/sign.ts"],
  ])("%s", (entry, path) => {
    const rows = rowsOf(readme, entry);
    const missing = [...new Set(exportsOf(path))].filter((name) => !isNamed(rows, name));
    expect(missing).toEqual([]);
  });
});
