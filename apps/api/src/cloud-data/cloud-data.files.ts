import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Deps } from "../infra/context.ts";
import { fileStream } from "../infra/files.ts";
import { instanceSetting } from "../infra/settings.ts";
import { openDestination } from "../storage-destinations/storage-destinations.service.ts";

export interface DataFiles {
  put: (key: string, file: string) => Promise<void>;
  putBytes: (key: string, body: Uint8Array) => Promise<void>;
  readBytes: (key: string) => Promise<Uint8Array | null>;
  open: (key: string) => Promise<{ sizeBytes: number; stream: ReadableStream<Uint8Array> } | null>;
  remove: (key: string) => Promise<void>;
  removePrefix: (prefix: string) => Promise<void>;
}

function diskFiles(directory: string): DataFiles {
  const pathOf = (key: string) => join(directory, key);
  return {
    async put(key, file) {
      await mkdir(dirname(pathOf(key)), { recursive: true, mode: 0o700 });
      await pipeline(createReadStream(file), createWriteStream(pathOf(key), { mode: 0o600 }));
    },
    async putBytes(key, body) {
      await mkdir(dirname(pathOf(key)), { recursive: true, mode: 0o700 });
      await writeFile(pathOf(key), body, { mode: 0o600 });
    },
    async readBytes(key) {
      return readFile(pathOf(key)).catch(() => null);
    },
    async open(key) {
      const info = await stat(pathOf(key)).catch(() => null);
      return info ? { sizeBytes: info.size, stream: fileStream(pathOf(key)) } : null;
    },
    async remove(key) {
      await rm(pathOf(key), { force: true });
    },
    async removePrefix(prefix) {
      await rm(pathOf(prefix), { recursive: true, force: true });
    },
  };
}

export async function dataFiles(deps: Deps): Promise<DataFiles> {
  const destinationId = await instanceSetting(deps.db, "cloud.data.destinationId");
  if (destinationId === null) {
    if ((await instanceSetting(deps.db, "instance.profile")) === "cloud") {
      throw new Error("the cloud profile has no storage destination for exports and imports");
    }
    return diskFiles(deps.exports.directory);
  }
  const store = await openDestination(deps, deps.db, destinationId);
  return {
    put: store.put,
    putBytes: store.putBytes,
    async readBytes(key) {
      if (!(await hasObject(store, key))) {
        return null;
      }
      return new Uint8Array(await new Response(await store.open(key)).arrayBuffer());
    },
    async open(key) {
      const found = (await store.list(key)).find((entry) => entry.key === key);
      return found ? { sizeBytes: found.sizeBytes, stream: await store.open(key) } : null;
    },
    remove: store.remove,
    async removePrefix(prefix) {
      for (const entry of await store.list(prefix)) {
        await store.remove(entry.key);
      }
    },
  };
}

async function hasObject(store: { list: (prefix: string) => Promise<{ key: string }[]> }, key: string) {
  return (await store.list(key)).some((entry) => entry.key === key);
}

export async function discardFile(deps: Deps, key: string) {
  try {
    await (await dataFiles(deps)).remove(key);
  } catch (error) {
    deps.log("cloudData.fileDiscardFailed", { key, reason: error instanceof Error ? error.message.slice(0, 200) : "" });
  }
}
