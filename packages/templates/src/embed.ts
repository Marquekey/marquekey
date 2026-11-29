import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const FOLDERS = ["snippets"];

const SOURCE = join(import.meta.dirname, "..");

export const EMBED_TARGET = join(SOURCE, "..", "..", "apps", "cli", "internal", "templates");

function listTree(root: string, start = ""): string[] {
  return readdirSync(join(root, start), { withFileTypes: true }).flatMap((entry) => {
    const path = join(start, entry.name);
    return entry.isDirectory() ? listTree(root, path) : [path];
  });
}

export function embedTemplates(source: string = SOURCE, target: string = EMBED_TARGET) {
  for (const folder of FOLDERS) {
    rmSync(join(target, folder), { recursive: true, force: true });
    mkdirSync(join(target, folder), { recursive: true });
    cpSync(join(source, folder), join(target, folder), { recursive: true });
  }
}

export function treeDifferences(source: string, target: string): string[] {
  const differences: string[] = [];
  for (const folder of FOLDERS) {
    const sourceFiles = listTree(source, folder);
    const targetFiles = statSync(join(target, folder), { throwIfNoEntry: false }) ? listTree(target, folder) : [];
    for (const file of new Set([...sourceFiles, ...targetFiles])) {
      if (!sourceFiles.includes(file) || !targetFiles.includes(file)) {
        differences.push(`${file}: ${sourceFiles.includes(file) ? "missing in the copy" : "extra in the copy"}`);
      } else if (!readFileSync(join(source, file)).equals(readFileSync(join(target, file)))) {
        differences.push(`${file}: differs`);
      }
    }
  }
  return differences;
}

if (import.meta.main) {
  embedTemplates();
}
