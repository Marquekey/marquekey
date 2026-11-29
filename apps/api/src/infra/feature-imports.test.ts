import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";

const SOURCE_ROOT = new URL("../", import.meta.url);
const SHARED_FOLDERS = new Set(["infra"]);
const ENTERPRISE_FOLDER = "enterprise";

async function featureNodes(): Promise<string[]> {
  const entries = await readdir(SOURCE_ROOT, { withFileTypes: true });
  const core = entries
    .filter((entry) => entry.isDirectory() && !SHARED_FOLDERS.has(entry.name) && entry.name !== ENTERPRISE_FOLDER)
    .map((entry) => entry.name);
  const enterprise = (
    await readdir(new URL(`${ENTERPRISE_FOLDER}/`, SOURCE_ROOT), { withFileTypes: true }).catch(() => [])
  )
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${ENTERPRISE_FOLDER}/${entry.name}`);
  return [...core, ...enterprise];
}

function nodeOf(path: string): string {
  const [first, second] = path.split("/");
  return first === ENTERPRISE_FOLDER ? `${first}/${second}` : (first ?? "");
}

async function featureImports(): Promise<Map<string, Set<string>>> {
  const nodes = await featureNodes();
  const graph = new Map<string, Set<string>>();
  for (const node of nodes) {
    const targets = new Set<string>();
    const files = (await readdir(new URL(`${node}/`, SOURCE_ROOT), { recursive: true })).filter(
      (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.endsWith(".test-lab.ts"),
    );
    for (const file of files) {
      const fileUrl = new URL(`${node}/${file}`, SOURCE_ROOT);
      const source = await readFile(fileUrl, "utf8");
      for (const match of source.matchAll(/from\s+"(\.\.\/[^"]+)"|import\(\s*"(\.\.\/[^"]+)"\s*\)/g)) {
        const specifier = match[1] ?? match[2] ?? "";
        const resolved = new URL(specifier, fileUrl).pathname.slice(SOURCE_ROOT.pathname.length);
        const target = nodeOf(resolved);
        if (target !== node && nodes.includes(target)) {
          targets.add(target);
        }
      }
    }
    graph.set(node, targets);
  }
  return graph;
}

test("no two features of the API import each other, directly or through other features", async () => {
  const graph = await featureImports();
  const cycles: string[] = [];
  for (const start of graph.keys()) {
    const pending: string[][] = [[start]];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const path = pending.pop() ?? [];
      const last = path.at(-1) ?? start;
      for (const next of graph.get(last) ?? []) {
        if (next === start) {
          cycles.push([...path, start].join(" -> "));
          continue;
        }
        if (visited.has(next)) {
          continue;
        }
        visited.add(next);
        pending.push([...path, next]);
      }
    }
  }
  assert.deepEqual(cycles, []);
});

test("no feature imports the routes or the repository of another feature", async () => {
  const nodes = await featureNodes();
  const privateImports: string[] = [];
  for (const node of nodes) {
    const files = (await readdir(new URL(`${node}/`, SOURCE_ROOT), { recursive: true })).filter(
      (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.endsWith(".test-lab.ts"),
    );
    for (const file of files) {
      const fileUrl = new URL(`${node}/${file}`, SOURCE_ROOT);
      const source = await readFile(fileUrl, "utf8");
      for (const match of source.matchAll(/from\s+"(\.\.\/[^"]+\.(?:routes|repository)\.ts)"/g)) {
        const resolved = new URL(match[1] ?? "", fileUrl).pathname.slice(SOURCE_ROOT.pathname.length);
        if (nodeOf(resolved) !== node && nodes.includes(nodeOf(resolved))) {
          privateImports.push(`${node}/${file} -> ${resolved}`);
        }
      }
    }
  }
  assert.deepEqual(privateImports, []);
});
