import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isInstallablePath, isRelativePath } from "../src/grammar.ts";
import { RECENT_REQS_MAX } from "../src/state.ts";

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const countOf = (path: string) => (JSON.parse(read(path)) as { vectors: unknown[] }).vectors.length;

describe("SPEC.md and the README say what the vectors hold", () => {
  const spec = read("SPEC.md");
  const readme = read("README.md");

  test("the vector counts of the text are the ones of each index.json", () => {
    const v1 = countOf("vectors/v1/index.json");
    const brand = countOf("vectors/brand/index.json");
    expect(spec).toContain(`The suite \`vectors/v1\` has ${v1} vectors`);
    expect(spec).toContain(`\`vectors/brand\` holds ${brand} vectors`);
    expect(readme).toContain(`\`vectors/v1\` has ${v1} vectors`);
    expect(readme).toContain(`\`vectors/brand\` has the ${brand} vectors`);
  });

  test("the layout of section 13.1 names every vector directory", () => {
    const layout = /### 13\.1 Layout\n\n```text\n([\s\S]*?)```/.exec(spec)?.[1] ?? "";
    const directories = readdirSync(join(ROOT, "vectors"), { withFileTypes: true }).filter((entry) =>
      entry.isDirectory(),
    );
    expect(directories.length).toBeGreaterThan(1);
    for (const directory of directories) {
      expect(layout).toContain(`vectors/${directory.name}/`);
    }
  });

  test("section 6.6 describes the brand procedure the verifiers and the vectors have", () => {
    const brand = /### 6\.6 Brand and emission report\n([\s\S]*?)\n## 7\./.exec(spec)?.[1] ?? "";
    expect(brand).not.toContain("do not exercise them");
    expect(brand).toContain("`verifyBrandBundle`");
    expect(brand).toContain("`brand.sign`");
    expect(brand).toContain("section 13.7");
  });

  test("section 13.4 lists every key of the state of a bundle output", () => {
    const listed =
      /`state` of a `bundle` is the complete stored state of section 8\.7 \(([^)]*)\)/.exec(spec)?.[1] ?? "";
    const expected = JSON.parse(read("vectors/v1/valid/basic.json")) as { expected: { state: object } };
    const keys = Object.keys(expected.expected.state);
    expect([...listed.matchAll(/`(\w+)`/g)].map(([, key]) => key).sort()).toEqual([...keys].sort());
    expect(listed).toContain(
      `always all ${["zero", "one", "two", "three", "four", "five", "six", "seven"][keys.length]} keys`,
    );
  });

  test("section 3.2 lists the cap of recentReqs", () => {
    expect(spec).toContain(`| \`recentReqs\` entries of a state | ${RECENT_REQS_MAX} (\`invalid_config\`) |`);
  });

  test("a brand asset path is a relative path, not an install path", () => {
    const brand = /### 6\.6 Brand and emission report\n([\s\S]*?)\n## 7\./.exec(spec)?.[1] ?? "";
    expect(brand).toContain("path: relative path");
    expect(brand).not.toContain("path: install path");
    expect(brand).toContain("which is `too_large` (section 3.1)");
    expect([isRelativePath("nul.svg"), isInstallablePath("nul.svg")]).toEqual([true, false]);
  });
});
