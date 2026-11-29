import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Hex } from "../infra/encoding.ts";
import { etagMatches } from "../infra/etag.ts";

export const VECTORS_VERSION = "v1";
const VECTORS_ROOT = fileURLToPath(new URL("../../../../packages/format/vectors/v1", import.meta.url));

export interface VectorsDownload {
  version: typeof VECTORS_VERSION;
  files: Record<string, unknown>;
}

export interface VectorsPayload {
  body: VectorsDownload;
  etag: string;
}

async function jsonFiles(root: string, folder = ""): Promise<string[]> {
  const entries = await readdir(join(root, folder), { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        return jsonFiles(root, path);
      }
      return entry.name.endsWith(".json") ? [path] : [];
    }),
  );
  return nested.flat().sort();
}

export async function readVectors(root: string = VECTORS_ROOT): Promise<VectorsPayload> {
  const files: Record<string, unknown> = {};
  for (const path of await jsonFiles(root)) {
    files[path] = JSON.parse(await readFile(join(root, path), "utf8"));
  }
  const body: VectorsDownload = { version: VECTORS_VERSION, files };
  return { body, etag: `"${await sha256Hex(JSON.stringify(body))}"` };
}

let cached: Promise<VectorsPayload> | null = null;

function currentVectors(): Promise<VectorsPayload> {
  cached ??= readVectors();
  cached.catch(() => {
    cached = null;
  });
  return cached;
}

export async function vectorsFor(ifNoneMatch: string | undefined) {
  const { body, etag } = await currentVectors();
  return { body, etag, isUnchanged: etagMatches(ifNoneMatch, etag) };
}
