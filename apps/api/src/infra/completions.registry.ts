import { discoverExport } from "./discovery.ts";
import type { Completion } from "./openapi.ts";

const SOURCE_ROOT = new URL("../", import.meta.url);

function isCompletions(value: unknown): value is Record<string, Completion> {
  return typeof value === "object" && value !== null;
}

export async function discoverCompletions(root: URL = SOURCE_ROOT): Promise<Record<string, Completion>> {
  const all: Record<string, Completion> = {};
  for (const { file, value } of await discoverExport(root, ".completions.ts", "completions", isCompletions)) {
    for (const [field, completion] of Object.entries(value)) {
      if (Object.hasOwn(all, field)) {
        throw new Error(`${file} declares the completion of ${field}, already declared by another feature`);
      }
      all[field] = completion;
    }
  }
  return all;
}

export const ID_COMPLETIONS = await discoverCompletions();
