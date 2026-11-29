import { readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const SKIPPED_FOLDERS = new Set(["node_modules", "dist", ".git", ".astro", ".vite", ".turbo", "coverage"]);

export function listFiles(root: string, start = ""): string[] {
  const path = join(root, start);
  const entry = statSync(path, { throwIfNoEntry: false });
  if (!entry) {
    return [];
  }
  if (!entry.isDirectory()) {
    return [start.split(sep).join("/")];
  }
  return readdirSync(path, { withFileTypes: true }).flatMap((child) =>
    SKIPPED_FOLDERS.has(child.name) ? [] : listFiles(root, join(start, child.name)),
  );
}

export function repositoryRoot(): string {
  return join(import.meta.dirname, "..");
}
